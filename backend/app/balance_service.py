from decimal import Decimal

from bson import ObjectId

from app.balances import calculate_net_balances, simplify_balances
from app.db import get_database


async def _balance_data(group_id: ObjectId) -> tuple[dict[str, int], list[dict], list[dict]]:
    database = get_database()
    expenses = await database.expenses.find({"group_id": group_id}).to_list(length=None)
    settlements = await database.settlements.find({"group_id": group_id}).to_list(length=None)
    balances = calculate_net_balances(expenses, settlements)
    transfers = simplify_balances(balances)
    members = await database.memberships.find({"group_id": group_id}).to_list(length=None)
    return balances, transfers, members


def transfer_amount(amount_tenths: int) -> str:
    return f"{Decimal(amount_tenths) / 10:.1f}"


async def public_balance(group_id: ObjectId, user_id: str | None = None) -> dict:
    database = get_database()
    balances, transfers, members = await _balance_data(group_id)
    ids = [member["user_id"] for member in members]
    users = await database.users.find(
        {"_id": {"$in": [ObjectId(member_id) for member_id in ids if ObjectId.is_valid(member_id)]}}
    ).to_list(length=None)
    names = {str(user["_id"]): user["display_name"] for user in users}
    formatted_transfers = [
        {
            "from_user_id": transfer["from_user_id"],
            "from_name": names.get(transfer["from_user_id"], "Member"),
            "to_user_id": transfer["to_user_id"],
            "to_name": names.get(transfer["to_user_id"], "Member"),
            "amount": transfer_amount(transfer["amount_tenths"]),
        }
        for transfer in transfers
    ]
    user_transfers = [
        transfer for transfer in formatted_transfers
        if user_id is None or transfer["from_user_id"] == user_id or transfer["to_user_id"] == user_id
    ]
    return {
        "net_amount": transfer_amount(balances.get(user_id, 0)) if user_id else None,
        "transfers": formatted_transfers,
        "user_transfers": user_transfers,
    }
