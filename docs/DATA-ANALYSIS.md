# Data analysis

Exact calculations over a table in a spreadsheet or CSV file you gave the
app. The code is `packages/artifacts/src/analysis`; the route is
`POST /api/analysis`.

The principle: **the application computes every number.** A language
model is unreliable at arithmetic, so it is never asked to add a column.
The model — or you — chooses *what* to compute from a fixed list of
operations; the application does the computing and says what it did.

**No generated code is run.** There is no Python, no SQL and no formula
language behind this: a request is a small structured description, checked
against a schema, and anything outside the list is refused.

## Where the data comes from

A stored document that contains a table: an Excel or OpenDocument sheet, a
CSV or TSV file ([`DOCUMENTS.md`](DOCUMENTS.md)). Each sheet is one table.
Tables inside Word, PowerPoint or PDF files are text for searching; they
are not available for calculation.

## Operations

| Operation | What it returns |
| --- | --- |
| `profile` | Each column's type, how many values are filled, how many distinct |
| `describe` | For chosen columns: count, sum, mean, median, minimum, maximum, sample standard deviation |
| `query` | Filter, group, aggregate, sort, pick columns — see below |
| `duplicates` | Rows that repeat on the chosen columns, with their row numbers |
| `quality` | Empty cells, values that do not fit their column's type, text that looks like a number but was not read as one |

A `query` may combine:

- **filters:** equals, not equals, greater / less than (or equal),
  contains, in a list, is empty, is not empty;
- **group by** up to 4 columns;
- **aggregates** (up to 12): sum, count, average, minimum, maximum, median,
  distinct count; and a group's *share of* the total;
- **sort** by up to 4 columns;
- **limit:** 200 result rows by default, at most 1,000.

A request that names a column that does not exist, or asks for the sum of
a text column, is refused with a message that says so. Nothing is guessed
and no "closest" column is substituted.

## Exact arithmetic

Sums and averages are computed in decimal arithmetic, not in the binary
floating point that makes `0.1 + 0.2` come out as `0.30000000000000004`.
Money columns add up to the cent.

Division results are rounded half-up — means to 6 decimal places, shares
to 2 — and the result says so.

## How numbers and dates are read

`parseNumber` (`packages/artifacts/src/analysis/parse.ts`) accepts both
conventions used in Estonian and English files.

| Written | Read as |
| --- | --- |
| `1 234,50` · `1234,50` · `1,5` | 1234.50 · 1234.50 · 1.5 (decimal comma) |
| `1,234.50` · `1,234,567` | 1234.50 · 1234567 (thousands comma) |
| `99 €` · `€99` · `$99` | 99 |
| `12,5 %` | 12.5 — the percentage as written, not 0.125 |
| `(120)` | −120 |
| `1,234` on its own | **Ambiguous** (one thousand two hundred thirty-four, or one and a bit?). Left as text and reported, not guessed |

Dates are read as ISO (`2026-12-31`), `31.12.2026` and `31/12/2026`. A
date such as `03/04/2026`, which could be either order, is read
day-first, the Estonian way.

Values that could not be read as their column's type are counted and
listed by the `quality` operation. They are left out of sums, and the
result says how many were left out.

Identifiers are kept as text: a value with leading zeros (`007`, a postal
code) or a very long digit string (an account or personal code) is not
turned into a number.

## Every result says what was done

A result has three parts:

- the **table** of figures;
- **computed** — plain lines such as which rows were filtered, what was
  grouped, how many rows went in;
- **warnings** — anything that limits the result: values left out, a
  result cut at the row limit, a source table that was itself cut when the
  file was read.

When a model presents an analysis in a reply, the figures it was given are
these; the sentence around them is the model's. Compare with the table if
it matters.

## Limits

| | |
| --- | --- |
| Rows in a table | 200,000 |
| Columns | 200 |
| Groups | 5,000 |
| Result rows returned | 1,000 |

A file is read with the document limits (50,000 rows per sheet by default,
fewer on a computer with little memory). When a sheet was cut at that
limit, every result from it carries a warning that the figures cover only
the rows that were read.

## In the app

**Knowledge** → open a spreadsheet or CSV document → *Data analysis*:
buttons for profile, describe, quality and duplicates, and a form for a
grouped total. A result can be saved as a real Excel or CSV file
([`ARTIFACTS.md`](ARTIFACTS.md)).

In an agent task the same engine is the `data_analyze` tool
([`TOOLS.md`](TOOLS.md)). It is a read-only tool: it changes nothing.

## API

```
POST /api/analysis
{ "documentId": "…", "table": "Sheet1", "request": { "operation": "describe", "columns": ["Amount"] } }
```

`table` is optional; the first table is used without it. The answer holds
`columns`, `rows`, `totalRows`, `computed` and `warnings`. A document that
is still being read answers 409; one without a table, 422.

## Money calculations

Exact decimal arithmetic for common money questions
(`packages/artifacts/src/analysis/finance.ts`, validated by
`financeRequest.ts`):

| Operation | Fields | Result |
| --- | --- | --- |
| `add_vat` | `net`, `ratePercent` | net, VAT, gross |
| `remove_vat` | `gross`, `ratePercent` | net, VAT, gross |
| `margin` | `cost`, `price` | profit, margin % (of price), markup % (of cost) |
| `percentage_change` | `from`, `to` | change % |
| `share` | `part`, `total` | share % |
| `compound_growth` | `start`, `ratePercent`, `periods` | end value |
| `growth_rate` | `start`, `end`, `periods` | rate per period % |
| `loan_payment` | `principal`, `annualRatePercent`, `payments`, `paymentsPerYear` (12) | payment, total paid, total interest |

Amounts are numbers or plain decimal strings (no exponent, at most 1e15);
rates are between −100 and 1000; periods and payments at most 1200;
`places` is 0–8 (default 2, rounded half up). An unknown field or a value
outside these bounds is refused. A result that is not defined — a
percentage of zero — is `null`, never a guess.

Where it is reachable:

- **In the app:** the *Money calculations* panel under *Calculate* on a
  spreadsheet's page in Knowledge.
- **API:** `POST /api/analysis/finance` with `{ "request": { "operation": "add_vat", "net": "100", "ratePercent": 24 } }`;
  an invalid request answers 422 with the reason.
- **Agent tasks:** the `finance_calc` tool (read category, no side effect).

**This is arithmetic, not advice.** Every result carries the note "This is
a calculation from the figures you entered, not financial, tax or
investment advice" in English and Estonian. The app does not know tax
rules, does not choose a VAT rate for you and does not model fees,
rounding conventions of a bank or changing interest.

## Not included

- No running of generated code, and no free-form formulas.
- No joins across tables or files.
- No statistics beyond the list above: no regression, forecasting,
  correlation or significance tests.
- No charts from this page directly; a chart is made through a generated
  file.
- No reading of a workbook's own formulas: the stored values are used as
  they were saved.
