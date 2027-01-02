"""Approvals API endpoints - pending chore/reward approvals."""
import logging
from typing import List
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from sqlalchemy.orm import Session, joinedload

logger = logging.getLogger(__name__)

from ..database import get_db
from ..deps import require_parent
from ..models import ChoreClaim, RewardClaim, Kid, Chore, Reward, User
from ..schemas import (
    PendingApprovalsResponse, ChoreClaimResponse, RewardClaimResponse,
    PendingCountResponse, ApprovalHistoryItem, ChoreApproveRequest,
    DecisionResult, DecisionsRequest, DecisionsResponse, RewardApproveRequest,
)
from .chores import approve_chore, disapprove_chore
from .rewards import approve_reward, disapprove_reward

router = APIRouter()


@router.get("/pending", response_model=PendingApprovalsResponse)
def get_pending_approvals(db: Session = Depends(get_db), _user: User = Depends(require_parent)):
    """Get all pending approvals for parents to review.

    Responses carry kid/chore/reward names (v0.17.0, joinedload — mirrors
    /history) so consumers like the header bell need no client-side joins.
    """
    chore_claims = db.query(ChoreClaim).options(
        joinedload(ChoreClaim.kid),
        joinedload(ChoreClaim.chore),
    ).filter(ChoreClaim.status == "claimed").all()

    reward_claims = db.query(RewardClaim).options(
        joinedload(RewardClaim.kid),
        joinedload(RewardClaim.reward),
    ).filter(RewardClaim.status == "pending").all()

    return PendingApprovalsResponse(
        chores=[
            ChoreClaimResponse.model_validate(c).model_copy(update={
                "kid_name": c.kid.name if c.kid else None,
                "chore_name": c.chore.name if c.chore else None,
            })
            for c in chore_claims
        ],
        rewards=[
            RewardClaimResponse.model_validate(c).model_copy(update={
                "kid_name": c.kid.name if c.kid else None,
                "reward_name": c.reward.name if c.reward else None,
            })
            for c in reward_claims
        ],
    )


@router.get("/pending/count", response_model=PendingCountResponse)
def get_pending_count(db: Session = Depends(get_db), _user: User = Depends(require_parent)):
    """Get count of pending approvals."""
    chore_count = db.query(ChoreClaim).filter(
        ChoreClaim.status == "claimed"
    ).count()

    reward_count = db.query(RewardClaim).filter(
        RewardClaim.status == "pending"
    ).count()

    return {
        "chores": chore_count,
        "rewards": reward_count,
        "total": chore_count + reward_count
    }


@router.post("/decide", response_model=DecisionsResponse)
def decide(
    request: DecisionsRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    admin: User = Depends(require_parent),
):
    """Settle several requests in one call, one after the other.

    "Approve all" as parallel calls would add to the same kid's points at the same
    time and could lose some. One that fails (already decided, not enough points)
    does not stop the rest.
    """
    results = []
    for d in request.decisions:
        try:
            if d.kind == "chore":
                body = ChoreApproveRequest(kid_id=d.kid_id)
                if d.approve:
                    approve_chore(d.id, body, background_tasks, db, admin)
                else:
                    disapprove_chore(d.id, body, db, admin)
            else:
                decide_reward = approve_reward if d.approve else disapprove_reward
                decide_reward(d.id, RewardApproveRequest(kid_id=d.kid_id), db, admin)
            results.append(DecisionResult(ok=True))
        except HTTPException as e:
            db.rollback()
            results.append(DecisionResult(ok=False, detail=str(e.detail)))
    return DecisionsResponse(results=results)


@router.get("/history", response_model=List[ApprovalHistoryItem])
def get_approval_history(
    limit: int = 50,
    db: Session = Depends(get_db),
    _user: User = Depends(require_parent),
):
    """Get recent approval history."""
    chore_history = db.query(ChoreClaim).options(
        joinedload(ChoreClaim.kid),
        joinedload(ChoreClaim.chore),
    ).filter(
        ChoreClaim.status.in_(["approved", "disapproved"])
    ).order_by(ChoreClaim.approved_at.desc()).limit(limit).all()

    reward_history = db.query(RewardClaim).options(
        joinedload(RewardClaim.kid),
        joinedload(RewardClaim.reward),
    ).filter(
        RewardClaim.status.in_(["approved", "disapproved"])
    ).order_by(RewardClaim.approved_at.desc()).limit(limit).all()

    # Combine and sort
    all_history = []

    for claim in chore_history:
        all_history.append({
            "type": "chore",
            "id": claim.id,
            "kid_name": claim.kid.name if claim.kid else "Unknown",
            "item_name": claim.chore.name if claim.chore else "Unknown",
            "status": claim.status,
            "points": claim.points_awarded,
            "approved_by": claim.approved_by,
            "timestamp": claim.approved_at
        })

    for claim in reward_history:
        all_history.append({
            "type": "reward",
            "id": claim.id,
            "kid_name": claim.kid.name if claim.kid else "Unknown",
            "item_name": claim.reward.name if claim.reward else "Unknown",
            "status": claim.status,
            "points": -claim.points_spent if claim.points_spent else 0,
            "approved_by": claim.approved_by,
            "timestamp": claim.approved_at
        })

    # Sort by timestamp
    all_history.sort(key=lambda x: x["timestamp"] or "", reverse=True)

    return all_history[:limit]
