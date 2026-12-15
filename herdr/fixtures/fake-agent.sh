#!/bin/sh
# Stands in for a base harness binary: prints the environment it got and its arguments.
env | grep -E '^(ANTHROPIC_|API_TIMEOUT|HERDR_HARNESS|CLAUDE_CODE)' | sort
echo "argv: $*"
