"""Makes one app patch on the hub, when a device asks for a patch from a build that has none.

    python android/make-patch.py <old build .apk> <new build .apk> <patch .zst>

The hub (server.js, /apk/latest?patch_from=) runs this when a device is on a build the hub still
keeps (app-debug.v<code>.apk) but publish-apk.py made no patch from it. That happens when a device
was away while builds were published: the car unit on Dec 10 was on 271, unreachable since Dec 9,
and the hub only had patches from 272 to 277, 262, 260 and 249, so it would have downloaded the
whole 329 MB over a phone's hotspot. The owner, Dec 2: "Always make micro patches part of it."

Same patch as publish-apk.py makes (its make_patch, level 9), opened again and compared with the
new build before it is kept. Written to <patch>.part and renamed, so a half patch is never served.
Prints the patch's size in bytes; exits 1 on anything wrong.
"""
import hashlib, importlib.util, os, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("publish_apk", os.path.join(HERE, "publish-apk.py"))
pub = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pub)


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__.split("\n\n")[1])
    old_path, new_path, out = sys.argv[1:]
    old = open(old_path, "rb").read()
    new = open(new_path, "rb").read()
    z = pub.zstd()
    t = time.time()
    patch = pub.make_patch(z, old, new, 9)
    if hashlib.sha256(pub.apply_patch(z, old, patch, len(new))).digest() != hashlib.sha256(new).digest():
        sys.exit("the patch did not give the new build back")
    part = out + ".part"
    with open(part, "wb") as f:
        f.write(patch)
    os.replace(part, out)
    print(len(patch), f"{time.time() - t:.1f}s")


if __name__ == "__main__":
    main()
