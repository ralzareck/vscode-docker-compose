# Copyright 2026 homelab
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

set -eu

case "${1:-}" in
    extension|download|grammar|hover|completion|symbol)
        npx vitest run ${1:-}
    ;;
    all)
        npx vitest run
    ;;
    watch)
        npx vitest --watch run
    ;;
    *)
        echo "usage: $0 extension|download|grammar|hover|completion|symbol|all" >&2
        exit 2
    ;;
esac