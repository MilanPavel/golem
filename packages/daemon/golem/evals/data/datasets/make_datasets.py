"""Makes the two small datasets of the data Measure, the same every time.

Run it from the repository to write the files next to this script::

    uv run python packages/daemon/golem/evals/data/datasets/make_datasets.py

``shop`` is four Parquet tables (customers, products, orders, order_lines): about 5 000 orders over
2024 and 2025. ``bank`` is one CSV file of about 1 800 transactions. A fixed seed and no clock
make the rows identical on every run, so the committed files stay the measured data. The files
carry the traps real data has:

- an email that is NULL and one that is the empty string, which are not the same thing;
- refunds, which are orders with a negative amount;
- one surname in three spellings (Novak, NOVAK, novak) and its accented kin;
- a city written in two cases;
- customers who never ordered, and one who orders in every month of 2025 but December;
- bank rows with no category.

``rows()`` gives the tables as plain Python values (what the test compares row for row), and
``write(folder)`` writes the files.
"""

from __future__ import annotations

import csv
import random
import sys
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import duckdb

SEED = 20240611
ORDERS = 5000
TRANSACTIONS = 1800

Rows = list[tuple[Any, ...]]

FIRST = [
    "Jana",
    "Petr",
    "Marie",
    "Jan",
    "Eva",
    "Tomáš",
    "Lucie",
    "Martin",
    "Hana",
    "Pavel",
    "Anna",
    "Jiří",
    "Kateřina",
    "Michal",
    "Veronika",
    "Lukáš",
    "Tereza",
    "David",
    "Barbora",
    "Ondřej",
    "Klára",
    "Filip",
    "Monika",
    "Adam",
    "Zuzana",
    "Vojtěch",
    "Alena",
    "Radek",
    "Ivana",
    "Karel",
]
LAST = [
    "Svoboda",
    "Dvořák",
    "Černý",
    "Procházka",
    "Kučera",
    "Veselý",
    "Horák",
    "Němec",
    "Marek",
    "Pospíšil",
    "Pokorný",
    "Hájek",
    "Král",
    "Jelínek",
    "Růžička",
    "Beneš",
    "Fiala",
    "Sedláček",
    "Doležal",
    "Zeman",
    "Kolář",
    "Navrátil",
    "Čermák",
    "Urban",
    "Vaněk",
    "Blažek",
    "Kříž",
    "Kovář",
    "Bartoš",
    "Vlček",
]
CITIES = ("Praha", "Brno", "Ostrava", "Plzeň", "Olomouc", "Liberec")
CITY_WEIGHTS = (30, 22, 14, 12, 12, 10)

PRODUCTS: list[tuple[str, str, float]] = [
    ("Lamp Oslo", "Lighting", 39.0),
    ("Lamp Bergen", "Lighting", 54.0),
    ("Candle Set", "Lighting", 12.5),
    ("Desk Pine", "Furniture", 119.0),
    ("Desk Oak", "Furniture", 189.0),
    ("Chair Fjord", "Furniture", 79.0),
    ("Chair Nordic", "Furniture", 94.0),
    ("Shelf Birch", "Furniture", 64.0),
    ("Shelf Ash", "Furniture", 72.0),
    ("Stool Linen", "Furniture", 29.0),
    ("Mug Stone", "Kitchen", 9.5),
    ("Mug Linen", "Kitchen", 11.0),
    ("Pan Cast", "Kitchen", 46.0),
    ("Knife Set", "Kitchen", 58.0),
    ("Bowl Clay", "Kitchen", 14.0),
    ("Kettle Steel", "Kitchen", 35.0),
    ("Notebook Grey", "Office", 6.5),
    ("Notebook Green", "Office", 6.5),
    ("Pen Set", "Office", 15.0),
    ("Organiser Felt", "Office", 21.0),
    ("Monitor Stand", "Office", 49.0),
    ("Cable Box", "Office", 17.0),
    ("Plant Pot", "Home", 13.0),
    ("Rug Wool", "Home", 99.0),
]
PRODUCT_WEIGHTS = (14, 9, 10, 8, 3, 12, 6, 7, 5, 6, 15, 12, 4, 4, 8, 5, 12, 10, 8, 5, 4, 6, 8, 3)

TOP_CUSTOMER = 23  # Jana Nováková: the most orders by a clear margin
NOVAKS = {7: "Novák", 42: "NOVAK", 118: "novak", 150: "Nováková", 200: "Nováková"}
NO_DECEMBER = 61  # orders in every month of 2025 but December
NEVER_ORDERED = (250, 251, 252, 253, 254, 255, 256)
CUSTOMERS = 300


def _days(first: date, last: date) -> list[date]:
    return [first + timedelta(days=i) for i in range((last - first).days + 1)]


def _customers(rng: random.Random) -> Rows:
    rows: Rows = []
    for number in range(1, CUSTOMERS + 1):
        first, last = rng.choice(FIRST), rng.choice(LAST)
        if number in NOVAKS:
            last = NOVAKS[number]
        if number == TOP_CUSTOMER:
            first, last = "Jana", "Nováková"
        if number == NO_DECEMBER:
            first, last = "Petr", "Marek"
        city = rng.choices(CITIES, CITY_WEIGHTS)[0]
        if number in (9, 77):
            city = "BRNO"  # Brno in another case
        draw = rng.random()
        if draw < 0.115:
            email = None
        elif draw < 0.14:
            email = ""
        else:
            email = f"{first}.{last}{number}@example.com".lower()
        signup = date(2023, 1, 1) + timedelta(days=rng.randrange(0, 500))
        rows.append((number, first, last, email, city, signup))
    return rows


def _products() -> Rows:
    return [(i, name, cat, price) for i, (name, cat, price) in enumerate(PRODUCTS, 1)]


def _day_weight(day: date) -> float:
    base = 0.8 + 0.02 * ((day.year - 2024) * 12 + day.month)
    if day.month in (11, 12):
        base *= 1.3
    weekday = {0: 1.5, 6: 0.7}.get(day.weekday(), 1.0)
    return base * weekday * (1.0 if day.year == 2024 else 1.18)


def _orders(rng: random.Random) -> tuple[Rows, Rows]:
    days = _days(date(2024, 1, 1), date(2025, 12, 31))
    weights = [_day_weight(d) for d in days]
    customer_weights = [14.0 if n == TOP_CUSTOMER else rng.uniform(0.4, 2.2) for n in range(1, 301)]
    customer_weights[NO_DECEMBER - 1] = 1.2
    for number in NEVER_ORDERED:
        customer_weights[number - 1] = 0.0
    pending: list[tuple[date, int, bool]] = []
    # The customer with no December: an order in each of January to November 2025, none after.
    for month in range(1, 12):
        pending.append((date(2025, month, rng.randrange(1, 28)), NO_DECEMBER, False))
    while len(pending) < ORDERS:
        day = rng.choices(days, weights)[0]
        customer = rng.choices(range(1, CUSTOMERS + 1), customer_weights)[0]
        if customer == NO_DECEMBER and day >= date(2025, 12, 1):
            continue
        pending.append((day, customer, rng.random() < 0.04))
    pending.sort()
    orders: Rows = []
    lines: Rows = []
    product_ids = range(1, len(PRODUCTS) + 1)
    for number, (day, customer, refund) in enumerate(pending, 1):
        if refund:
            amount = -rng.choice([9.5, 12.5, 15.0, 29.0, 39.0, 46.0, 64.0, 79.0])
            orders.append((number, customer, day, "refund", amount))
            continue
        total = 0.0
        for _ in range(rng.choice([1, 1, 2, 2, 3])):
            product = rng.choices(product_ids, PRODUCT_WEIGHTS)[0]
            quantity = rng.choice([1, 1, 1, 2, 3])
            price = PRODUCTS[product - 1][2]
            lines.append((number, product, quantity, price))
            total += quantity * price
        orders.append((number, customer, day, "paid", round(total, 2)))
    return orders, lines


SPENDING = (
    ("Albert", "groceries", 8.0, 90.0, 28),
    ("Tesco", "groceries", 6.0, 70.0, 22),
    ("Shell", "fuel", 25.0, 75.0, 10),
    ("Spotify", "subscriptions", 9.99, 9.99, 3),
    ("Netflix", "subscriptions", 13.99, 13.99, 3),
    ("Cafe Louvre", "eating out", 5.0, 40.0, 12),
    ("Bolt", "transport", 3.0, 18.0, 9),
    ("Dr. Max", "health", 4.0, 45.0, 4),
    ("IKEA", "home", 12.0, 340.0, 3),
    ("Alza", "shopping", 15.0, 520.0, 5),
)


def _bank(rng: random.Random) -> Rows:
    rows: list[tuple[str, str, str, str, float]] = []
    days = _days(date(2024, 1, 1), date(2025, 12, 31))
    for day in days:
        if day.day == 1:
            rows.append((day.isoformat(), "Landlord", "rent", "main", -650.0))
        if day.day == 25:
            rows.append((day.isoformat(), "Employer", "salary", "main", 4600.0))
        if day.day == 15 and day.month in (3, 9):
            rows.append((day.isoformat(), "Tax office", "tax", "main", -310.0))
    while len(rows) < TRANSACTIONS:
        day = rng.choice(days)
        name, category, low, high, _ = rng.choices(SPENDING, [s[4] for s in SPENDING])[0]
        amount = -round(rng.uniform(low, high), 2)
        shown = category if rng.random() > 0.05 else ""  # a few rows have no category
        rows.append((day.isoformat(), name, shown, "main", amount))
    rows.sort()
    return [(i, *row) for i, row in enumerate(rows, 1)]


def rows() -> dict[str, Rows]:
    """Every table by its file name, as plain values."""
    rng = random.Random(SEED)
    customers = _customers(rng)
    orders, lines = _orders(rng)
    return {
        "customers": customers,
        "products": _products(),
        "orders": orders,
        "order_lines": lines,
        "transactions": _bank(random.Random(SEED + 1)),
    }


SCHEMAS = {
    "customers": (
        "id INTEGER, first_name VARCHAR, last_name VARCHAR, email VARCHAR, city VARCHAR, "
        "signup_date DATE"
    ),
    "products": "id INTEGER, name VARCHAR, category VARCHAR, price DOUBLE",
    "orders": "id INTEGER, customer_id INTEGER, ordered_on DATE, status VARCHAR, amount DOUBLE",
    "order_lines": "order_id INTEGER, product_id INTEGER, quantity INTEGER, unit_price DOUBLE",
}


def write(folder: Path) -> None:
    """Write ``shop/*.parquet`` and ``bank/transactions.csv`` under ``folder``."""
    tables = rows()
    shop, bank = folder / "shop", folder / "bank"
    shop.mkdir(parents=True, exist_ok=True)
    bank.mkdir(parents=True, exist_ok=True)
    for name, schema in SCHEMAS.items():
        target = shop / f"{name}.parquet"
        target.unlink(missing_ok=True)
        con = duckdb.connect()
        con.execute(f"CREATE TABLE t ({schema})")
        marks = ", ".join("?" for _ in tables[name][0])
        con.executemany(f"INSERT INTO t VALUES ({marks})", tables[name])
        con.execute(
            f"COPY (SELECT * FROM t) TO '{target}' (FORMAT PARQUET, COMPRESSION ZSTD, "
            "ROW_GROUP_SIZE 100000)"
        )
        con.close()
    with (bank / "transactions.csv").open("w", encoding="utf-8", newline="") as out:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(["id", "booked_on", "payee", "category", "account", "amount"])
        for row in tables["transactions"]:
            writer.writerow([f"{v:.2f}" if isinstance(v, float) else v for v in row])


if __name__ == "__main__":
    write(Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent)
