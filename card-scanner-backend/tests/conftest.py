"""Shared fixtures. Every image is generated; no photo of a real card is used."""

from __future__ import annotations

import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for path in (ROOT, os.path.dirname(os.path.abspath(__file__))):
    if path not in sys.path:
        sys.path.insert(0, path)

import synth  # noqa: E402


@pytest.fixture(scope="session")
def front_card():
    return synth.make_card()


@pytest.fixture(scope="session")
def back_card():
    return synth.make_card(back=True)


@pytest.fixture(scope="session")
def front_photo(front_card):
    """A sharp, evenly lit front on a table, rotated 3 degrees. Returns (photo, true corners)."""
    return synth.place_on_table(front_card, scale=1.3, angle_deg=3)


@pytest.fixture(scope="session")
def back_photo(back_card):
    return synth.place_on_table(back_card, scale=1.3, angle_deg=-2)


@pytest.fixture(scope="session")
def clean_grade(front_photo, back_photo):
    """One full front+back grading run shared by the tests that only read it."""
    from grading_service import grade_card_image

    return grade_card_image(synth.to_pil(front_photo[0]), synth.to_pil(back_photo[0]))


@pytest.fixture()
def settings(tmp_path):
    from service_config import Settings

    return Settings(
        temp_dir=tmp_path / "temp",
        index_dir=tmp_path / "index",
        feedback_dir=tmp_path / "feedback",
        operation_wait_ms=200,
    )


@pytest.fixture()
def client(settings):
    from app import create_app

    return create_app(settings).test_client()
