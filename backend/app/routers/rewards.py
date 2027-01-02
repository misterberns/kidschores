"""Rewards API endpoints."""
import logging
from datetime import datetime, timezone
from typing import List, Optional
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)

from ..database import get_db, SessionLocal
from ..deps import require_auth, require_parent, assert_kid_access
from ..models import Reward, RewardClaim, Kid, User, Parent
from ..schemas import (
    RewardCreate, RewardUpdate, RewardResponse,
    RewardRedeemRequest, RewardApproveRequest, RewardClaimResponse,
    MessageResponse
)
from ..services.gamification import evaluate_badges
from ..services.email_service import email_service

router = APIRouter()


async def email_notify_parents_reward_redeemed(kid_id: str, kid_name: str, reward_name: str, points_spent: int):
    """Email all parents associated with this kid when a reward is redeemed.

    Opens its OWN DB session — runs after the request session is closed.
    """
    db = SessionLocal()
    try:
        if not email_service.is_configured():
            return
        parents = db.query(Parent).all()
        for parent in parents:
            if kid_id in (parent.associated_kids or []):
                if parent.user_id:
                    user = db.query(User).filter(User.id == parent.user_id).first()
                    if user and user.email:
                        await email_service.send_reward_redeemed_email(
                            to_email=user.email,
                            parent_name=parent.name,
                            kid_name=kid_name,
                            reward_name=reward_name,
                            points_spent=points_spent,
                        )
    except Exception as e:
        logger.error(f"Background task email_notify_parents_reward_redeemed failed: {e}")
    finally:
        db.close()


@router.get("", response_model=List[RewardResponse])
@router.get("/", response_model=List[RewardResponse], include_in_schema=False)
def list_rewards(db: Session = Depends(get_db), _user: User = Depends(require_auth)):
    """List all rewards."""
    return db.query(Reward).all()


@router.post("", response_model=RewardResponse)
@router.post("/", response_model=RewardResponse, include_in_schema=False)
def create_reward(reward: RewardCreate, db: Session = Depends(get_db), _admin: User = Depends(require_parent)):
    """Create a new reward."""
    db_reward = Reward(**reward.model_dump())
    db.add(db_reward)
    db.commit()
    db.refresh(db_reward)
    return db_reward


@router.get("/{reward_id}", response_model=RewardResponse)
def get_reward(reward_id: str, db: Session = Depends(get_db), _user: User = Depends(require_auth)):
    """Get reward by ID."""
    reward = db.query(Reward).filter(Reward.id == reward_id).first()
    if not reward:
        raise HTTPException(status_code=404, detail="Reward not found")
    return reward


@router.put("/{reward_id}", response_model=RewardResponse)
def update_reward(reward_id: str, reward_update: RewardUpdate, db: Session = Depends(get_db), _admin: User = Depends(require_parent)):
    """Update reward."""
    reward = db.query(Reward).filter(Reward.id == reward_id).first()
    if not reward:
        raise HTTPException(status_code=404, detail="Reward not found")

    update_data = reward_update.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(reward, field, value)

    db.commit()
    db.refresh(reward)
    return reward


@router.delete("/{reward_id}")
def delete_reward(reward_id: str, db: Session = Depends(get_db), _admin: User = Depends(require_parent)):
    """Delete reward."""
    reward = db.query(Reward).filter(Reward.id == reward_id).first()
    if not reward:
        raise HTTPException(status_code=404, detail="Reward not found")

    db.delete(reward)
    db.commit()
    return {"message": "Reward deleted"}


@router.post("/{reward_id}/redeem", response_model=RewardClaimResponse)
def redeem_reward(reward_id: str, request: RewardRedeemRequest, background_tasks: BackgroundTasks, db: Session = Depends(get_db), user: User = Depends(require_auth)):
    """Kid requests to redeem a reward."""
    # A kid-linked account may only redeem for its own kid_id.
    assert_kid_access(db, user, request.kid_id)

    reward = db.query(Reward).filter(Reward.id == reward_id).first()
    if not reward:
        raise HTTPException(status_code=404, detail="Reward not found")

    kid = db.query(Kid).filter(Kid.id == request.kid_id).first()
    if not kid:
        raise HTTPException(status_code=404, detail="Kid not found")

    # Check if kid is eligible
    if reward.eligible_kids and request.kid_id not in reward.eligible_kids:
        raise HTTPException(status_code=400, detail="Kid not eligible for this reward")

    # Check if kid has enough points
    if kid.points < reward.cost:
        raise HTTPException(
            status_code=400,
            detail=f"Not enough points. Need {reward.cost}, have {kid.points}"
        )

    # Create claim
    status = "pending" if reward.requires_approval else "approved"
    claim = RewardClaim(
        kid_id=request.kid_id,
        reward_id=reward_id,
        status=status,
        points_spent=reward.cost
    )

    # If no approval required, deduct points immediately
    if not reward.requires_approval:
        kid.points -= reward.cost
        claim.approved_at = datetime.now(timezone.utc)

    db.add(claim)

    # Gamification: first-redemption badge ("champion")
    evaluate_badges(db, kid, context={"redeemed": True})

    db.commit()
    db.refresh(claim)

    # Send email notification to parents (in background — task opens its own session)
    background_tasks.add_task(email_notify_parents_reward_redeemed, kid.id, kid.name, reward.name, reward.cost)

    return claim


def _pending_claim(db: Session, reward_id: str, kid_id: Optional[str]) -> Optional[RewardClaim]:
    """The request to decide: this kid's, or the oldest one when no kid is named."""
    query = db.query(RewardClaim).filter(
        RewardClaim.reward_id == reward_id,
        RewardClaim.status == "pending",
    )
    if kid_id:
        query = query.filter(RewardClaim.kid_id == kid_id)
    return query.order_by(RewardClaim.requested_at.asc()).first()


@router.post("/{reward_id}/approve", response_model=RewardClaimResponse)
def approve_reward(reward_id: str, request: RewardApproveRequest, db: Session = Depends(get_db), admin: User = Depends(require_parent)):
    """Parent approves a reward redemption."""
    # Find pending claim
    claim = _pending_claim(db, reward_id, request.kid_id)

    if not claim:
        raise HTTPException(status_code=404, detail="No pending redemption found")

    reward = db.query(Reward).filter(Reward.id == reward_id).first()
    kid = db.query(Kid).filter(Kid.id == claim.kid_id).first()
    if not kid:
        raise HTTPException(status_code=404, detail="Kid for this claim no longer exists")

    # Derive parent_name from JWT if not provided
    parent_name = request.parent_name
    if not parent_name:
        parent = db.query(Parent).filter(Parent.user_id == admin.id).first()
        parent_name = parent.name if parent else (admin.display_name or admin.email)

    # Deduct the points recorded AT REDEMPTION TIME (claim.points_spent), not the live
    # reward.cost which may have been edited since. Re-check the balance and floor at 0.
    cost = claim.points_spent if claim.points_spent is not None else (reward.cost if reward else 0)
    if kid.points < cost:
        raise HTTPException(
            status_code=400,
            detail=f"Not enough points to approve. Needs {cost}, has {int(kid.points)}."
        )
    kid.points -= cost
    if kid.points < 0:
        kid.points = 0

    # Update claim
    claim.status = "approved"
    claim.approved_at = datetime.now(timezone.utc)
    claim.approved_by = parent_name

    db.commit()
    db.refresh(claim)
    return claim


@router.post("/{reward_id}/disapprove", response_model=MessageResponse)
def disapprove_reward(reward_id: str, request: RewardApproveRequest, db: Session = Depends(get_db), admin: User = Depends(require_parent)):
    """Parent disapproves a reward redemption."""
    claim = _pending_claim(db, reward_id, request.kid_id)

    if not claim:
        raise HTTPException(status_code=404, detail="No pending redemption found")

    # Derive parent_name from JWT if not provided
    parent_name = request.parent_name
    if not parent_name:
        parent = db.query(Parent).filter(Parent.user_id == admin.id).first()
        parent_name = parent.name if parent else (admin.display_name or admin.email)

    claim.status = "disapproved"
    claim.approved_at = datetime.now(timezone.utc)
    claim.approved_by = parent_name

    db.commit()
    return {"message": "Reward disapproved"}
