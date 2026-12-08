from datetime import datetime

from sqlalchemy import DateTime, Float, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from database import Base


class DemandSnapshot(Base):
    __tablename__ = "demand_snapshots"
    __table_args__ = (
        # Latest-snapshot and per-cell history reads.
        Index("ix_demand_snapshots_created_at", "created_at"),
        Index("ix_demand_snapshots_h3_index_created_at", "h3_index", "created_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    job_run_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("job_runs.id"), nullable=False, index=True
    )
    h3_index: Mapped[str] = mapped_column(String, index=True, nullable=False)
    lat: Mapped[float] = mapped_column(Float, nullable=False)
    lng: Mapped[float] = mapped_column(Float, nullable=False)
    lookback_days: Mapped[int] = mapped_column(Integer, default=30, nullable=False)
    historical_request_count: Mapped[int] = mapped_column(
        Integer, default=0, nullable=False
    )
    predicted_demand: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    model_name: Mapped[str | None] = mapped_column(String, nullable=True)
    method: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
