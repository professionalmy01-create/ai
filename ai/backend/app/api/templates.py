from typing import List
from fastapi import APIRouter, HTTPException, status

from app.core.templates import get_template, list_templates
from app.models.business import BusinessTemplate

router = APIRouter()


@router.get("", response_model=List[BusinessTemplate])
def get_business_templates():
    return list_templates()


@router.get("/{template_id}", response_model=BusinessTemplate)
def get_business_template(template_id: str):
    tpl = get_template(template_id)
    if not tpl:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Template '{template_id}' not found.",
        )
    return tpl
