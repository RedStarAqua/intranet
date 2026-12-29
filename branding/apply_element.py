
import json, shutil, os

root = os.environ.get("ELEMENT_ROOT", "/srv/element-web")
br = os.path.join(root, "branding")
os.makedirs(br, exist_ok=True)
# unpack tar to branding (already unpacked by shell before this script? do it here via tarfile)
import tarfile
with tarfile.open(os.environ.get("ELEMENT_BRANDING_TGZ", "/tmp/el-branding.tgz")) as tf:  # nosec B108  # nosemgrep (operator archive path; extractall uses filter=data)
    tf.extractall(br, filter="data")  # nosemgrep: trailofbits.python.tarfile-extractall-traversal.tarfile-extractall-traversal - filter=data refuses traversal members

for f in ["config.json", "index.html", "manifest.json"]:
    src = os.path.join(root, f)
    bak = src + ".bak-intranet"
    if not os.path.exists(bak):
        shutil.copyfile(src, bak)

# config.json
shutil.copyfile(os.path.join(br, "config.json"), os.path.join(root, "config.json"))

# index.html
p = os.path.join(root, "index.html")
t = open(p).read()
t = t.replace("<title>Element</title>", "<title>IntraNet Chat</title>")
t = t.replace('content="Element"', 'content="IntraNet Chat"')
t = t.replace('<meta name="theme-color" content="#ffffff">', '<meta name="theme-color" content="#151a17">')
if "/branding/intranet.css" not in t:
    t = t.replace("</head>", '    <link rel="stylesheet" href="/branding/intranet.css">\n    <link rel="icon" type="image/svg+xml" href="/branding/logo.svg">\n  </head>')
open(p, "w").write(t)

# manifest.json
mp = os.path.join(root, "manifest.json")
m = json.load(open(mp))
m["name"] = "IntraNet Chat"
m["short_name"] = "IntraNet"
m["theme_color"] = "#151a17"
m["related_applications"] = []
json.dump(m, open(mp, "w"), indent=2)

# vector icons (both plain and hashed filenames)
pairs = {"24.png": "24.png", "24.97ab000.png": "24.png",
         "120.png": "120.png", "120.570a7f9.png": "120.png",
         "144.png": "144.png", "144.5a63bf2.png": "144.png",
         "152.png": "152.png", "152.1ccdc8a.png": "152.png",
         "180.png": "180.png", "180.30b915f.png": "180.png",
         "512.png": "512.png", "512.7ce350d.png": "512.png",
         "1024.png": "1024.png"}
for dst, src in pairs.items():
    shutil.copyfile(os.path.join(br, "icon-" + src), os.path.join(root, "vector-icons", dst))
print("applied")
