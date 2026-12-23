import crypto from 'crypto';
import type { Request, Response } from 'express';
import { bot } from './bot-instance';
import { config } from './config';
import { createLogger } from './logger';
import { saveSpamReview, claimSpamReview, finishSpamReview, rejectSpamReview } from './database';

const log = createLogger('spam-filter');
const secret = process.env.TELEGRAM_INGRESS_SECRET || '';
const upstream = process.env.TELEGRAM_INGRESS_UPSTREAM || '';
const modelUrl = (process.env.SPAM_MODEL_URL || '').replace(/\/+$/, '');
const mode = process.env.SPAM_FILTER_MODE || 'observe';
const threshold = Number(process.env.SPAM_THRESHOLD || '0.95');

function enabled() {
    return !!secret && !!upstream && !!modelUrl && ['observe', 'review', 'auto'].includes(mode)
        && Number.isFinite(threshold) && threshold > 0 && threshold <= 1;
}

// A Telegram start command contains no support request. Forwarding it creates
// a Chatwoot conversation even when the visitor never sends a question.
export function isStartCommand(text: unknown): boolean {
    return typeof text === 'string' && /^\/start(?:@[a-z0-9_]+)?(?:\s|$)/i.test(text.trim());
}

function authenticated(value: string | undefined) {
    if (!value || !secret) return false;
    const a = Buffer.from(value);
    const b = Buffer.from(secret);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function forward(payload: string) {
    // The configured URL must point directly to the original Chatwoot endpoint.
    const response = await fetch(upstream, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: payload, redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('Upstream rejected update');
}

export async function telegramIngress(req: Request, res: Response) {
    if (!enabled()) { res.sendStatus(404); return; }
    if (!authenticated(req.get('X-Telegram-Bot-Api-Secret-Token'))) {
        res.sendStatus(403); return;
    }
    const update = req.body;
    if (!Number.isSafeInteger(update?.update_id)) { res.sendStatus(400); return; }
    if (mode === 'auto' && (isStartCommand(update?.message?.text) || isStartCommand(update?.edited_message?.text))) {
        log.info('Ignored Telegram start command', { updateId: update.update_id });
        res.sendStatus(200); return;
    }
    const payload = JSON.stringify(update);
    const text = update?.message?.text || update?.message?.caption
        || update?.edited_message?.text || update?.edited_message?.caption;
    if (typeof text === 'string' && text.trim()) {
        try {
            const response = await fetch(modelUrl + '/classify', {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ text: text.slice(0, 12000) }),
                signal: AbortSignal.timeout(8000),
            });
            if (!response.ok) throw new Error('Classifier unavailable');
            const scores = await response.json() as { spam?: number; fraud?: number };
            if (typeof scores.spam !== 'number' || typeof scores.fraud !== 'number') throw new Error('Invalid scores');
            const score = scores.spam + scores.fraud;
            if (!Number.isFinite(score) || score < 0 || score > 1.001) throw new Error('Invalid scores');
            if (score >= threshold) {
                log.info('Suspicious Telegram update', { updateId: update.update_id, score, mode });
                if (mode === 'auto') {
                    // Acknowledge to Telegram without forwarding or notifying
                    // the administrator. No manual review is required.
                    res.sendStatus(200); return;
                }
                if (mode === 'review') {
                    const inserted = saveSpamReview(update.update_id, payload, score);
                    if (inserted) {
                        try {
                            await bot.telegram.sendMessage(config.telegramAdminId,
                                `⚠️ Telegram 待审核消息 #${update.update_id}\n模型评分 ${score.toFixed(3)}\n\n${text.slice(0, 3000)}`,
                                { link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: [[
                                    { text: '放行', callback_data: `spam_release:${update.update_id}` },
                                    { text: '拒绝', callback_data: `spam_reject:${update.update_id}` },
                                ]] } });
                        } catch { log.error('Review notification failed', { updateId: update.update_id }); }
                    }
                    res.sendStatus(200); return;
                }
            }
        } catch {
            if (mode === 'auto') {
                // Telegram retries non-2xx deliveries. Never forward an
                // unclassified message while automatic filtering is active.
                log.warn('Spam check unavailable; requesting retry', { updateId: update.update_id });
                res.sendStatus(503); return;
            }
            log.warn('Spam check failed; forwarding update', { updateId: update.update_id });
        }
    }
    try {
        await forward(payload);
        res.sendStatus(200);
    } catch {
        log.warn('Chatwoot forwarding failed', { updateId: update.update_id });
        res.sendStatus(502); // Telegram may retry.
    }
}

export async function handleSpamCallback(ctx: import('telegraf').Context, data: string): Promise<boolean> {
    const match = /^(spam_release|spam_reject):(\d+)$/.exec(data);
    if (!match) return false;
    if (ctx.from?.id.toString() !== config.telegramAdminId) {
        await ctx.answerCbQuery('无权限'); return true;
    }
    const id = Number(match[2]);
    if (!Number.isSafeInteger(id)) { await ctx.answerCbQuery('参数错误'); return true; }
    if (match[1] === 'spam_reject') {
        const ok = rejectSpamReview(id);
        await ctx.answerCbQuery(ok ? '已拒绝' : '已处理');
        if (ok) { try { await ctx.editMessageReplyMarkup({ inline_keyboard: [] }); } catch { /* ignore */ } }
        return true;
    }
    const payload = claimSpamReview(id);
    if (!payload) { await ctx.answerCbQuery('已处理或正在处理'); return true; }
    try {
        await forward(payload);
        finishSpamReview(id, 'released');
        await ctx.answerCbQuery('已放行');
        try { await ctx.editMessageReplyMarkup({ inline_keyboard: [] }); } catch { /* ignore */ }
    } catch {
        finishSpamReview(id, 'pending');
        await ctx.answerCbQuery('转发失败，请重试');
    }
    return true;
}
