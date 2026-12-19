#!/bin/sh
# Test runner used by the npm scripts:
#
#   npm test            run the whole Vitest suite
#   npm run test:watch  run it in watch mode
#
# An optional argument is passed through to vitest as a filename filter, so
# any test-file name works: diagnostic, recognition, extension, completion,
# download, errors, grammar, hover, symbol, mocks, ...

set -eu

case "${1:-all}" in
    all)
        npx vitest run
    ;;
    watch)
        npx vitest --watch run
    ;;
    *)
        npx vitest run "$1"
    ;;
esac
