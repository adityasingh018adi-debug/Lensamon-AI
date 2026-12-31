from lensmon_ai.rules import CameraRules

from test_rules import person, rule, run

DESK = {"id": "z1", "name": "Reception", "polygon": [[0.5, 0.0], [1.0, 0.0], [1.0, 1.0], [0.5, 1.0]]}


def count_rule(mode: str, people: int, dur: float = 10, **kw):
    return rule(type="people_count", zone=DESK, minDurationSec=dur, cooldownSec=600, params={"countMode": mode, "people": people}, **kw)


def test_unattended_fires_once_after_the_time_and_says_how_long():
    fired = run(CameraRules([count_rule("below", 1, 60)]), [[person(0.2)]] * 200)  # someone, but outside the area
    assert [(t - 1000, x.message, x.count) for t, x in fired] == [(60.0, "No one seen at Reception for 1 min", 0)]


def test_unattended_restarts_the_clock_at_the_first_sighting_even_an_unsure_one():
    frames = [[]] * 16 + [[person(0.7, 0.4)]] + [[]] * 16  # 8 s empty, one unsure sighting, 8 s empty
    assert run(CameraRules([count_rule("below", 1)]), frames) == []


def test_not_enough_staff():
    fired = run(CameraRules([count_rule("below", 2)]), [[person(0.7)]] * 30)
    assert fired[0][1].message == "Only 1 person seen at Reception for 10 s, 2 needed"


def test_lost_video_is_not_nobody_there():
    e = CameraRules([count_rule("below", 1, 60)])
    assert run(e, [[]] * 20) == []                    # 10 s empty, then no frames for 5 minutes
    assert run(e, [[]] * 20, start=1300.0) == []      # the clock starts again


def test_queue_needs_more_than_the_limit_and_survives_missed_frames():
    three, two = [person(0.6), person(0.75), person(0.9)], [person(0.6), person(0.9)]
    assert run(CameraRules([count_rule("above", 3, 30)]), [three] * 100) == []
    frames = ([three] * 16 + [two] * 5) * 5            # one person missed for 2.5 s now and then
    fired = run(CameraRules([count_rule("above", 2, 30)]), frames)
    assert len(fired) == 1 and fired[0][1].count == 3 and "more than 2" in fired[0][1].message


def test_someone_too_long_and_live_state():
    e = CameraRules([count_rule("above", 0, 20)])
    run(e, [[person(0.7)]] * 10)
    assert e.counts == {"r1": 1} and not e.holding     # not an alert before the time is up
    fired = run(e, [[person(0.7)]] * 60, start=1005.0)
    assert fired[0][1].message == "Someone has been at Reception for 20 s" and e.holding == {"r1"}


def test_person_behind_a_counter_counts_by_body_not_feet():
    low = dict(DESK, polygon=[[0.0, 0.3], [1.0, 0.3], [1.0, 0.7], [0.0, 0.7]])  # feet (y 0.8) are outside, body inside
    r = rule(type="people_count", zone=low, minDurationSec=5, params={"countMode": "below", "people": 1})
    assert run(CameraRules([r]), [[person(0.5)]] * 40) == []
