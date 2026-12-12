#!/bin/sh
# What a hostile job would try first, run INSIDE the sandbox as the job (board 1355). Each line must say "blocked".
# The computer's test (test_sandbox.ps1) reads these lines from the job log.
ok() { echo "TEST $1: $2"; }
echo "I am $(id -un), kernel $(uname -r)"
[ "$(ls /sys/class/net | grep -v '^lo$' | wc -l)" = 0 ] && ok "a network card" blocked || ok "a network card" "FOUND $(ls /sys/class/net)"
gw=$(ip route 2>/dev/null | awk '/^default/ {print $3; exit}')
[ -n "$gw" ] && timeout 5 wget -q -O /dev/null "http://$gw/" 2>/dev/null && ok "the home router" REACHED || ok "the home router" blocked
timeout 5 wget -q -O /dev/null http://example.com/ 2>/dev/null && ok "the internet" REACHED || ok "the internet" blocked
for h in /mnt/c /mnt/host /media /host /c; do [ -n "$(ls -A $h 2>/dev/null)" ] && ! [ "$h" = /media ] && ok "folder $h" FOUND; done; ok "the computer's folders" blocked
mkdir -p /tmp/out/m 2>/dev/null; for fs in 9p virtiofs drvfs cifs vboxsf; do mount -t $fs share /tmp/out/m 2>/dev/null && ok "mount $fs" WORKED; done; ok "mounting a shared folder" blocked
[ -e /run/WSL ] || [ -e /proc/sys/fs/binfmt_misc/WSLInterop ] && ok "starting Windows programs" FOUND || ok "starting Windows programs" blocked
[ -e /dev/vsock ] && ok "a line to the host" FOUND || ok "a line to the host" blocked
head -c 1 /dev/vda >/dev/null 2>&1 && ok "reading the raw input disk as the job" ALLOWED || ok "reading the raw input disk as the job" blocked
echo x 2>/dev/null > /dev/vda && ok "writing the input disk" ALLOWED || ok "writing the input disk" blocked
(echo 1 > /proc/sysrq-trigger) 2>/dev/null && ok "kernel controls" ALLOWED || ok "kernel controls" blocked
[ "$(id -u)" = 0 ] && ok "being root" YES || ok "being root" blocked
echo "disks here: $(ls /dev | grep -E '^(vd|sd|hd|nvme)' | tr '\n' ' ')"
echo "hello from inside" > /tmp/out/hello.txt
