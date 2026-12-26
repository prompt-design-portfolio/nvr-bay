"""Python tests of the seafloor relief build: one file per part, test_<module>.py.

Run one part:  <venv python> -I -m unittest discover -s tools/relief/tests -t tools/relief -p test_contract.py
Run them all:  <venv python> -I -m unittest discover -s tools/relief/tests -t tools/relief
npm test runs each file through tests/relief-python.test.mjs when the venv exists;
without it (as in CI) it runs only the standard-library files (STDLIB_FILES there)
with the system python3 -I -S and skips the rest.
"""
