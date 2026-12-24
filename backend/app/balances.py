from __future__ import annotations

from collections import defaultdict


def calculate_net_balances(expenses: list[dict], settlements: list[dict]) -> dict[str, int]:
    balances: dict[str, int] = defaultdict(int)
    for expense in expenses:
        amount = int(expense["amount_tenths"])
        payer_id = expense["paid_by_id"]
        splits = expense["splits"]
        total_shares = sum(int(split["shares"]) for split in splits)
        if total_shares <= 0:
            continue

        allocations = []
        allocated = 0
        for split in splits:
            numerator = amount * int(split["shares"])
            share, remainder = divmod(numerator, total_shares)
            allocations.append((split["user_id"], share, remainder))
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
        balances[settlement["from_user_id"]] += amount
        balances[settlement["to_user_id"]] -= amount
    return dict(balances)


def simplify_balances(balances: dict[str, int]) -> list[dict[str, int | str]]:
    debtors = [
        [user_id, -amount]
        for user_id, amount in balances.items()
        if amount < 0
    ]
    creditors = [
        [user_id, amount]
        for user_id, amount in balances.items()
        if amount > 0
    ]
    debtors.sort(key=lambda item: (-item[1], item[0]))
    creditors.sort(key=lambda item: (-item[1], item[0]))

    transfers = []
    debtor_index = creditor_index = 0
    while debtor_index < len(debtors) and creditor_index < len(creditors):
        amount = min(debtors[debtor_index][1], creditors[creditor_index][1])
        transfers.append({
            "from_user_id": debtors[debtor_index][0],
            "to_user_id": creditors[creditor_index][0],
            "amount_tenths": amount,
        })
        debtors[debtor_index][1] -= amount
        creditors[creditor_index][1] -= amount
        if debtors[debtor_index][1] == 0:
            debtor_index += 1
        if creditors[creditor_index][1] == 0:
            creditor_index += 1
    return transfers
