#!/usr/bin/env bash
set -euo pipefail

[[ ${DNAFORGE_EPHEMERAL_HOSTED_RUNNER:-} == 1 ]] || exit 2
if [[ ${1:-} == --stop ]]; then
  fixture=${2%/client.conf}
  [[ ${2:-} == "$HOME"/.dnaforge-ssh-????????/client.conf && -f "$fixture/server.pid" ]] || exit 2
  sudo -n tail -n 12 "$fixture/server.log" >&2
  sudo -n kill -TERM "$(cat "$fixture/server.pid")"
  rm -rf -- "$fixture"
  exit
fi
fixture=$(mktemp -d "$HOME/.dnaforge-ssh-XXXXXXXX")
trap 'rm -rf -- "$fixture"' ERR
ssh-keygen -q -t ed25519 -N '' -f "$fixture/host"
ssh-keygen -q -t ed25519 -N '' -f "$fixture/client"
install -m 600 "$fixture/client.pub" "$fixture/authorized_keys"
user=$(id -un)
port=22443
cat > "$fixture/server.conf" <<CONFIG
ListenAddress 127.0.0.1
Port $port
HostKey $fixture/host
PidFile $fixture/server.pid
AuthorizedKeysFile $fixture/authorized_keys
AllowUsers $user
PermitRootLogin prohibit-password
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM yes
AllowTcpForwarding no
X11Forwarding no
PermitTunnel no
CONFIG
printf '[127.0.0.1]:%s %s\n' "$port" "$(cat "$fixture/host.pub")" > "$fixture/known_hosts"
cat > "$fixture/client.conf" <<CONFIG
Host loopback-proof
  HostName 127.0.0.1
  Port $port
  User $user
  IdentityFile $fixture/client
  IdentitiesOnly yes
  BatchMode yes
  UserKnownHostsFile $fixture/known_hosts
  StrictHostKeyChecking yes
CONFIG
sudo -n install -d -m 755 /run/sshd
sudo -n /usr/sbin/sshd -t -f "$fixture/server.conf"
sudo -n /usr/sbin/sshd -f "$fixture/server.conf" -E "$fixture/server.log"
printf '%s\n' "$fixture/client.conf"
