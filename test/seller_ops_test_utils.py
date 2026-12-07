"""Test helpers for seller-ops resources."""

from contextlib import contextmanager
import tempfile

from seller_ops.store import Store


@contextmanager
def temporary_seller_ops_home(test_case):
    """Assert every Store is closed before TemporaryDirectory removes its DB."""
    with tempfile.TemporaryDirectory() as home:
        yield home
        test_case.assertEqual(Store.open_database_paths(home), [])
