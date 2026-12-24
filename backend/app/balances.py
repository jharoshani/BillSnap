from __future__ import annotations

from collections import defaultdict


def calculate_net_balances(expenses: list[dict], settlements: list[dict]) -> dict[str, int]:
    balances: dict[str, int] = defaultdict(int)
    for expense in expenses:
        amount = int(expense["amount_tenths"])
        payer_id = expense.get("paid_by_member_id", expense.get("paid_by_id"))
        splits = expense["splits"]
        total_shares = sum(int(split["shares"]) for split in splits)
        if total_shares <= 0:
            continue

        allocations = []
        allocated = 0
        for split in splits:
            numerator = amount * int(split["shares"])
            share, remainder = divmod(numerator, total_shares)
            member_id = split.get("member_id", split.get("user_id"))
            allocations.append((member_id, share, remainder))
            allocated += share
        leftovers = amount - allocated
        order = sorted(range(len(allocations)), key=lambda index: (-allocations[index][2], allocations[index][0]))
        for index in order[:leftovers]:
            member_id, share, remainder = allocations[index]
            allocations[index] = (member_id, share + 1, remainder)

        balances[payer_id] += amount
        for member_id, share, _ in allocations:
            balances[member_id] -= share

    for settlement in settlements:
        amount = int(settlement["amount_tenths"])
        from_id = settlement.get("from_member_id", settlement.get("from_user_id"))
        to_id = settlement.get("to_member_id", settlement.get("to_user_id"))
        balances[from_id] += amount
        balances[to_id] -= amount
    return dict(balances)


def simplify_balances(balances: dict[str, int]) -> list[dict[str, int | str]]:
    debtors = [
        [member_id, -amount]
        for member_id, amount in balances.items()
        if amount < 0
    ]
    creditors = [
        [member_id, amount]
        for member_id, amount in balances.items()
        if amount > 0
    ]
    debtors.sort(key=lambda item: (-item[1], item[0]))
    creditors.sort(key=lambda item: (-item[1], item[0]))

    transfers = []
    debtor_index = creditor_index = 0
    while debtor_index < len(debtors) and creditor_index < len(creditors):
        amount = min(debtors[debtor_index][1], creditors[creditor_index][1])
        transfers.append({
            "from_member_id": debtors[debtor_index][0],
            "to_member_id": creditors[creditor_index][0],
            "amount_tenths": amount,
        })
        debtors[debtor_index][1] -= amount
        creditors[creditor_index][1] -= amount
        if debtors[debtor_index][1] == 0:
            debtor_index += 1
        if creditors[creditor_index][1] == 0:
            creditor_index += 1
    return transfers
