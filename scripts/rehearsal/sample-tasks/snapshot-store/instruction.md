The small key-value store in `/app` keeps every version of a key, so that a
reader with a snapshot sees the values as they were when it was taken.
`crash_report.txt` describes a failed stress run. Keep `make test` passing.
