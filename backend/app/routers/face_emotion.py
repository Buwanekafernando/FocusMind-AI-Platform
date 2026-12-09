from fastapi import APIRouter, HTTPException

router = APIRouter(prefix="/api/observations", tags=["Facial Observations"])


@router.post("/face-expression", status_code=410)
def retired_expression_write():
    raise HTTPException(410, "Facial expression storage has been retired")
