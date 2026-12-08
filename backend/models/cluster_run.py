from datetime import datetime
from typing import TYPE_CHECKING, Any

from sqlalchemy import JSON, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from database import Base

if TYPE_CHECKING:
    from models.user import User


class ClusterRun(Base):
    __tablename__ = "cluster_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    run_uuid: Mapped[str] = mapped_column(
        String, unique=True, index=True, nullable=False
    )
    resolution: Mapped[int] = mapped_column(Integer, nullable=False)
    min_cluster_size: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String, default="clustered", nullable=False)
    mode: Mapped[str] = mapped_column(
        "ride_mode", String, default="live", nullable=False, index=True
    )
    demo_run_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    total_processed_requests: Mapped[int] = mapped_column(
        Integer, default=0, nullable=False
    )
    clusters_formed: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    noise_requests_count: Mapped[int] = mapped_column(
        Integer, default=0, nullable=False
    )
    created_by_user_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=True
    )
    cluster_summary: Mapped[list[dict[str, Any]] | None] = mapped_column(
        JSON, nullable=True
    )
    created_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    created_by: Mapped["User | None"] = relationship("User")
