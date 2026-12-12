"""build_image.py - the pool sandbox's whole Linux, as one boot file (board 1355).

The owner's hard line (Dec 9 2026): another person's job must never reach the computer it runs on. A job runs in a full
virtual machine (QEMU) made new for that job and thrown away after it: no network card, no shared folders, no USB,
no clipboard. The only ways in and out are two plain disks of bytes: one read-only (the job's input, a tar) and one
it writes (its output, a tar), which the computer reads as data and never runs.

The Linux is Alpine's own kernel and base files, held in memory: nothing is installed and nothing is kept.

  python build_image.py <alpine-minirootfs.tar.gz> <initramfs-virt> <out initrd>

The kernel (vmlinuz-virt) is used as it comes. Both downloads are checked against Alpine's published SHA-256 first.
"""
import gzip
import io
import sys
import tarfile

INIT = b"""#!/bin/sh
export PATH=/bin:/sbin:/usr/bin:/usr/sbin
mount -t proc proc /proc; mount -t sysfs sys /sys; mount -t devtmpfs dev /dev
chmod 755 /   # the boot file leaves it 0700, and the job could run nothing
mount -t tmpfs -o size=70%,mode=1777 tmp /tmp
[ -e /lib/modules ] || ln -s ../usr/lib/modules /lib/modules
for m in virtio_pci virtio_blk; do modprobe $m 2>/dev/null; done
n=0; while [ ! -b /dev/vdb ] && [ $n -lt 50 ]; do sleep 0.1; n=$((n+1)); done
die() { echo "SANDBOX broken: $1"; poweroff -f; }
[ -b /dev/vda ] && [ -b /dev/vdb ] || die "no disks"
echo "job:x:2000:2000::/tmp:/bin/sh" >> /etc/passwd; echo "job:x:2000:" >> /etc/group; echo "job:!::0:::::" >> /etc/shadow
[ "$(su -s /bin/sh job -c 'id -u')" = 2000 ] || die "no limited user"
echo "SANDBOX up"
mkdir -p /tmp/in /tmp/out
tar xf /dev/vda -C /tmp/in 2>/dev/null
chown -R job /tmp/in /tmp/out
LIMIT=$(cat /tmp/in/limit 2>/dev/null); case "$LIMIT" in ''|*[!0-9]*) LIMIT=600;; esac
cd /tmp/in
su -s /bin/sh job -c "timeout $LIMIT sh /tmp/in/run.sh" > /tmp/out/job.log 2>&1
echo $? > /tmp/out/rc
tar cf /dev/vdb -C /tmp/out . 2>/dev/null; sync
echo "SANDBOX done rc $(cat /tmp/out/rc)"
poweroff -f
"""


class Cpio:
    """The newc archive the kernel unpacks at boot."""

    def __init__(self):
        self.b = io.BytesIO()
        self.ino = 1

    def add(self, name, mode, data=b"", nlink=1, rdev=(0, 0)):
        self.ino += 1
        n = name.encode() + b"\0"
        f = [self.ino, mode, 0, 0, nlink, 0, len(data), 0, 0, rdev[0], rdev[1], len(n), 0]
        self.b.write(b"070701" + b"".join(b"%08X" % v for v in f))
        self.b.write(n)
        self.b.write(b"\0" * ((4 - (110 + len(n)) % 4) % 4))
        self.b.write(data)
        self.b.write(b"\0" * ((4 - len(data) % 4) % 4))

    def done(self):
        self.ino = -1
        self.add("TRAILER!!!", 0)
        return self.b.getvalue()


def main(rootfs, base_initramfs, out):
    c = Cpio()
    with tarfile.open(rootfs) as t:
        for m in t.getmembers():
            name = m.name.lstrip("./")
            if not name:
                continue
            if m.isdir():
                c.add(name, 0o040000 | m.mode, nlink=2)
            elif m.issym():
                c.add(name, 0o120777, m.linkname.encode())
            elif m.isfile():
                c.add(name, 0o100000 | m.mode, t.extractfile(m).read())
            elif m.islnk():
                c.add(name, 0o100000 | m.mode, t.extractfile(t.getmember(m.linkname)).read())
    c.add("init", 0o100755, INIT)
    with open(base_initramfs, "rb") as f:
        base = f.read()   # Alpine's own: the kernel's modules
    with open(out, "wb") as f:
        f.write(base)
        f.write(b"\0" * ((4 - len(base) % 4) % 4))
        f.write(gzip.compress(c.done(), 6))
    print("made", out)


if __name__ == "__main__":
    main(*sys.argv[1:4])
