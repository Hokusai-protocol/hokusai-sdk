#!/bin/bash
# Install the scan server's software on Ubuntu 24.04 (HOK-3725). Run as root:
#   install.sh <sdk commit> [hokusai-data-pipeline commit]
# With the second commit it also installs the report scorer, which requests from the site need (HOK-3738).
# It starts nothing: the service also needs /data/scan/queue.json and /etc/rework-scan.env.
set -euo pipefail
commit="$1"
scorer="${2:-}"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "Pass a full commit hash" >&2; exit 2; }
[[ -z "$scorer" || "$scorer" =~ ^[0-9a-f]{40}$ ]] || { echo "Pass a full commit hash for the scorer" >&2; exit 2; }

NODE=22.22.2 GH=2.108.0 PNPM=10.11.0
case "$(uname -m)" in
  aarch64)
    node_arch=arm64 node_sum=e9e1930fd321a470e29bb68f30318bf58e3ecb4acb4f1533fb19c58328a091fe
    gh_arch=arm64 gh_sum=46bb1b078dc84ce817b6a14dc1eeb3e1d7c7e6c16f61a84b73ed8a2f4466df02 ;;
  x86_64)
    node_arch=x64 node_sum=88fd1ce767091fd8d4a99fdb2356e98c819f93f3b1f8663853a2dee9b438068a
    gh_arch=amd64 gh_sum=09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e ;;
  *) echo "Unsupported processor" >&2; exit 2 ;;
esac

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -qy --no-install-recommends ca-certificates curl python3 python3-boto3 software-properties-common xz-utils
# The scan uses "git backfill", which Ubuntu 24.04's own Git is too old to have.
add-apt-repository -y ppa:git-core/ppa
apt-get install -qy --no-install-recommends git
[ -x "$(git --exec-path)/git" ] && git --list-cmds=main | grep -qx backfill || { echo "Git has no backfill command" >&2; exit 1; }

fetch() { # url sha256 strip-into
  local file; file="$(mktemp)"
  curl -fsSL --retry 5 -o "$file" "$1"
  echo "$2  $file" | sha256sum -c --quiet
  tar -xf "$file" -C "$3" --strip-components=1 --no-same-owner
  rm "$file"
}
fetch "https://nodejs.org/dist/v$NODE/node-v$NODE-linux-$node_arch.tar.xz" "$node_sum" /usr/local
fetch "https://github.com/cli/cli/releases/download/v$GH/gh_${GH}_linux_$gh_arch.tar.gz" "$gh_sum" /usr/local
npm install -g --silent "pnpm@$PNPM"

id scan >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin scan
install -d -o scan -g scan /opt/hokusai-sdk
runuser -u scan -- bash -euo pipefail -c '
  cd /opt/hokusai-sdk
  [ -d .git ] || git init -q
  git fetch -q --depth 1 https://github.com/Hokusai-protocol/hokusai-sdk "$0"
  git checkout -qf "$0"
  pnpm install --frozen-lockfile --silent
  pnpm --filter @hokusai/core build
  pnpm --filter @hokusai/scan build
' "$commit"

if [ -n "$scorer" ]; then
  apt-get install -qy --no-install-recommends python3-venv
  install -d -o scan -g scan /opt/hokusai-data-pipeline /opt/rework-scorer
  runuser -u scan -- bash -euo pipefail -c '
    cd /opt/hokusai-data-pipeline
    [ -d .git ] || git init -q
    git fetch -q --depth 1 https://github.com/Hokusai-protocol/hokusai-data-pipeline "$0"
    git checkout -qf "$0"
    python3 -m venv /opt/rework-scorer
    pip="/opt/rework-scorer/bin/pip install -q --no-cache-dir"
    $pip -r /opt/hokusai-sdk/scripts/corpus/server/scorer-requirements.txt
    $pip --no-deps --extra-index-url https://download.pytorch.org/whl/cpu -r requirements-tinker.txt
    # Stop here, not on the first request, if a package is missing. transformers is left out on purpose.
    missing="$(/opt/rework-scorer/bin/pip check | grep "is not installed" | grep -v "requires transformers," || true)"
    [ -z "$missing" ] || { echo "$missing" >&2; exit 1; }
    # The same if the scorer cannot write the prompt it was trained on.
    /opt/rework-scorer/bin/python -W ignore -c "import tinker; from src.arbiter.rework_live.fine_tuned import PromptBuilder; PromptBuilder.load()"
  ' "$scorer"
fi

if [ -d /run/systemd/system ]; then
  install -m 0644 /opt/hokusai-sdk/scripts/corpus/server/*.service /opt/hokusai-sdk/scripts/corpus/server/*.timer /etc/systemd/system/
  systemctl daemon-reload
fi
echo "Installed $commit"
