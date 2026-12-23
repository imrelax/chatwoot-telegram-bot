import os
from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from transformers import pipeline

classifier = None

@asynccontextmanager
async def lifespan(app):
    global classifier
    classifier = pipeline(
        "text-classification",
        model="Horizon-Labs/phishing-scam-detector-base",
        device=-1,
        trust_remote_code=False,
    )
    yield

app = FastAPI(lifespan=lifespan)

class Input(BaseModel):
    text: str = Field(min_length=1, max_length=12000)

@app.get("/health")
def health():
    return {"ready": classifier is not None}

@app.post("/classify")
def classify(data: Input):
    if classifier is None:
        raise HTTPException(status_code=503, detail="Model not ready")
    scores = classifier(data.text, top_k=None, truncation=True, max_length=384)
    if scores and isinstance(scores[0], list):
        scores = scores[0]
    result = {item["label"]: float(item["score"]) for item in scores}
    if not all(label in result for label in ("legitimate", "spam", "fraud")):
        raise HTTPException(status_code=500, detail="Unexpected model labels")
    return result
