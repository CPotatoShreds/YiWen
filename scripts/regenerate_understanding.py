"""提交全量奇术槽位重算，执行结果见 llm_gateway.jobs。"""
import asyncio

from sqlalchemy import select

from app.db.base import async_session_factory
from app.models.ability import Ability
from app.services.ai_jobs import stage_understanding


async def main() -> None:
    async with async_session_factory() as db:
        ids = (await db.scalars(select(Ability.id).order_by(Ability.id))).all()
        for aid in ids:
            await stage_understanding(db, aid)
        await db.commit()
        print(f"scheduled {len(ids)}")


if __name__ == "__main__":
    asyncio.run(main())
