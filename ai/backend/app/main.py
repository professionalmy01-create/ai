from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import get_settings
from app.api.health import router as health_router
from app.api.auth import router as auth_router
from app.api.workspaces import router as workspaces_router
from app.api.templates import router as templates_router
from app.api.businesses import router as businesses_router
from app.api.integrations import router as integrations_router
from app.api.workflows import router as workflows_router
from app.api.reliability import router as reliability_router
from app.api.dashboard import router as dashboard_router
from app.api.projects import router as projects_router


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title=settings.APP_NAME,
        version=settings.APP_VERSION,
        description="AIRE v1.5 Business Creation & Integration Platform (Zero-AI)",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(health_router, prefix="/api/v1", tags=["Health"])
    app.include_router(auth_router, prefix="/api/v1/auth", tags=["Authentication"])
    app.include_router(workspaces_router, prefix="/api/v1/workspaces", tags=["Workspaces"])
    app.include_router(templates_router, prefix="/api/v1/templates", tags=["Templates"])
    app.include_router(businesses_router, prefix="/api/v1/businesses", tags=["Businesses"])
    app.include_router(integrations_router, prefix="/api/v1/integrations", tags=["Integrations"])
    app.include_router(workflows_router, prefix="/api/v1/workflows", tags=["Workflows"])
    app.include_router(reliability_router, prefix="/api/v1/reliability", tags=["Reliability"])
    app.include_router(dashboard_router, prefix="/api/v1/dashboard", tags=["Dashboard"])
    app.include_router(projects_router, prefix="/api/v1", tags=["Projects and Tasks"])

    return app


app = create_app()
