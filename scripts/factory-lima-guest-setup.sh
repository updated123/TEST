#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "factory-lima-guest-setup.sh must run inside the Linux guest" >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive

sudo mkdir -p /etc/needrestart/conf.d
echo '$nrconf{restart} = '"'"'a'"'"';' | sudo tee /etc/needrestart/conf.d/no-prompt.conf >/dev/null

sudo apt-get update
sudo apt-get install -y \
  git curl jq zsh wget build-essential \
  python3 python3-pip python3-venv \
  ripgrep fd-find htop unzip zip ca-certificates iptables \
  awscli

sudo chsh -s /usr/bin/zsh "$(whoami)"

sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs

curl -fsSL https://bun.sh/install | bash

sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/debian/gpg | sudo tee /etc/apt/keyrings/docker.asc >/dev/null
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
sudo usermod -aG docker "$(whoami)"

sudo apt-get install -y chromium fonts-liberation xvfb
sudo ln -sf /usr/bin/chromium /usr/bin/google-chrome
sudo ln -sf /usr/bin/chromium /usr/bin/google-chrome-stable

wget -qO- https://cli.github.com/packages/githubcli-archive-keyring.gpg | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null
sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list >/dev/null
sudo apt-get update
sudo apt-get install -y gh

sudo npm i -g @openai/codex

mkdir -p "$HOME/.receipt"
grep -qxF 'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"' "$HOME/.zshenv" 2>/dev/null \
  || printf '%s\n' 'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"' >> "$HOME/.zshenv"

template_version="${RECEIPT_LIMA_TEMPLATE_VERSION:-receipt-factory-v1}"
printf '%s\n' "$template_version" > "$HOME/.receipt/factory-template-version"
