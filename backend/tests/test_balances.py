import unittest

from app.balances import calculate_net_balances, simplify_balances


class BalanceTests(unittest.TestCase):
    def test_rounding_remainder_is_allocated_and_balances_sum_to_zero(self):
        expenses = [{
            "amount_tenths": 10,
            "paid_by_member_id": "a",
            "splits": [
                {"member_id": "a", "shares": 1},
                {"member_id": "b", "shares": 1},
                {"member_id": "c", "shares": 1},
            ],
        }]

        balances = calculate_net_balances(expenses, [])

        self.assertEqual(sum(balances.values()), 0)
        self.assertEqual(balances["a"], 6)
        self.assertEqual(balances["b"], -3)
        self.assertEqual(balances["c"], -3)

    def test_settlement_reduces_the_debt_and_receivable(self):
        expenses = [{
            "amount_tenths": 100,
            "paid_by_id": "a",
            "splits": [{"user_id": "b", "shares": 1}],
        }]
        settlements = [{
            "amount_tenths": 30,
            "from_user_id": "b",
            "to_user_id": "a",
        }]

        balances = calculate_net_balances(expenses, settlements)
        transfers = simplify_balances(balances)

        self.assertEqual(balances, {"a": 70, "b": -70})
        self.assertEqual(transfers, [{
            "from_member_id": "b",
            "to_member_id": "a",
            "amount_tenths": 70,
        }])

    def test_unregistered_member_can_pay_and_owe_without_an_account_id(self):
        expenses = [{
            "amount_tenths": 120,
            "paid_by_member_id": "guest:invitee",
            "splits": [
                {"member_id": "guest:invitee", "shares": 1},
                {"member_id": "account:owner", "shares": 1},
            ],
        }]

        balances = calculate_net_balances(expenses, [])
        transfers = simplify_balances(balances)

        self.assertEqual(balances, {"guest:invitee": 60, "account:owner": -60})
        self.assertEqual(transfers, [{
            "from_member_id": "account:owner",
            "to_member_id": "guest:invitee",
            "amount_tenths": 60,
        }])

    def test_simplification_preserves_total_debt(self):
        transfers = simplify_balances({"a": 80, "b": 20, "c": -60, "d": -40})

        self.assertEqual(sum(item["amount_tenths"] for item in transfers), 100)
        resulting = {"a": 80, "b": 20, "c": -60, "d": -40}
        for transfer in transfers:
            amount = transfer["amount_tenths"]
            resulting[transfer["from_member_id"]] += amount
            resulting[transfer["to_member_id"]] -= amount
        self.assertEqual(resulting, {"a": 0, "b": 0, "c": 0, "d": 0})


if __name__ == "__main__":
    unittest.main()
