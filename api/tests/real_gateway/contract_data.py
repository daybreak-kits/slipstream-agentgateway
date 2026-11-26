"""Fixed scenario of the real-gateway contract gate (W10 ticket 43).

One place owns the topology, the request matrix and the expected numbers, so an
assertion never recomputes an expectation from the code under test. The money
values are hand-computed from the catalog price and the token counts the mock
upstream reports:

    11 input tokens  x $2/1M = 22 micro
     7 output tokens x $6/1M = 42 micro
    -> cost 64 micro; charge 64 x 1.2 = 76.8 -> 77 micro (half-up)

     9 input tokens  x $2/1M = 18 micro
     4 output tokens x $6/1M = 24 micro
    -> cost 42 micro; charge 42 x 1.2 = 50.4 -> 50 micro (half-up)
"""

from __future__ import annotations

from dataclasses import dataclass

#: Two upstream lanes; every lane is an independent mock server on 127.0.0.1.
ALPHA = "alpha-lane"
BETA = "beta-lane"

#: Upstream models imported through the real admin API, per lane. The model named
#: shared-model exists on both lanes on purpose: same upstream model name,
#: different access point, so the event must resolve to two different rows.
LANE_MODELS: dict[str, tuple[str, ...]] = {
    ALPHA: (
        "shared-model",
        "alpha-only",
        "alias-model",
        "stream-model",
        "code-400",
        "code-401",
        "code-429",
        "code-500",
        "code-503",
    ),
    BETA: ("shared-model",),
}

#: Public model authored by hand (create + target), pointing at alpha its row.
HANDWRITTEN_PUBLIC = "team-flagship"
HANDWRITTEN_TARGET = (ALPHA, "alpha-only")

#: Catalog price written through the admin API (dollars per 1M tokens + ratio).
PRICE_INPUT = "2"
PRICE_OUTPUT = "6"
MARKUP = "1.2"

#: Opening balance booked when the caller account is created (micro USD).
INITIAL_BALANCE_MICRO = 50_000_000


@dataclass(frozen=True, slots=True)
class Scenario:
    """One client request plus the event facts it must produce.

    reported_model is the name the mock answers with; it differs from the
    requested upstream model for alias-model (the "upstream reports another
    name" case). Failed requests have no answer name: the platform records the
    requested name in the answer column instead.
    """

    public: str
    lane: str
    model: str
    reported_model: str
    status: int = 200
    stream: bool = False
    input_tokens: int = 11
    output_tokens: int = 7
    cost_micro: int = 64
    charge_micro: int | None = 77


SUCCESS_SCENARIOS: tuple[Scenario, ...] = (
    Scenario(
        public=HANDWRITTEN_PUBLIC,
        lane=ALPHA,
        model="alpha-only",
        reported_model="alpha-only-served",
    ),
    Scenario(
        public=f"{ALPHA}/shared-model",
        lane=ALPHA,
        model="shared-model",
        reported_model="shared-model-served",
    ),
    Scenario(
        public=f"{BETA}/shared-model",
        lane=BETA,
        model="shared-model",
        reported_model="shared-model-served",
    ),
    Scenario(
        public=f"{ALPHA}/alias-model",
        lane=ALPHA,
        model="alias-model",
        reported_model="alias-model-served-v2",
    ),
    Scenario(
        public=f"{ALPHA}/stream-model",
        lane=ALPHA,
        model="stream-model",
        reported_model="stream-model-served",
        stream=True,
        input_tokens=9,
        output_tokens=4,
        cost_micro=42,
        charge_micro=50,
    ),
)

FAILURE_STATUSES: tuple[int, ...] = (400, 401, 429, 500, 503)

FAILURE_SCENARIOS: tuple[Scenario, ...] = tuple(
    Scenario(
        public=f"{ALPHA}/code-{status}",
        lane=ALPHA,
        model=f"code-{status}",
        reported_model=f"code-{status}",
        status=status,
        input_tokens=0,
        output_tokens=0,
        cost_micro=0,
        charge_micro=None,
    )
    for status in FAILURE_STATUSES
)

SCENARIOS: tuple[Scenario, ...] = SUCCESS_SCENARIOS + FAILURE_SCENARIOS

#: Total charge booked for the caller once every request is billed.
EXPECTED_CHARGED_MICRO = sum(
    scenario.charge_micro for scenario in SCENARIOS if scenario.charge_micro is not None
)
EXPECTED_BALANCE_MICRO = INITIAL_BALANCE_MICRO - EXPECTED_CHARGED_MICRO
