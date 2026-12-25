"""Makes the tasks' images build in a Farstep workspace: python3 -I prepare.py <suite> <certificate>.

Its network has a certificate of its own, Docker Hub limits downloads without an account, and the
image of uv is on a host that is closed. The base images stay the same: they are named by checksum.
"""

import glob
import os
import re
import shutil
import sys

suite, certificate = sys.argv[1:]
CERT = "/etc/zz-proxy-ca.crt"
NAMES = ("SSL_CERT_FILE", "CURL_CA_BUNDLE", "REQUESTS_CA_BUNDLE", "PIP_CERT", "NODE_EXTRA_CA_CERTS", "GIT_SSL_CAINFO")
TRUST = f"COPY zz-proxy-ca.crt {CERT}\nENV " + " ".join(f"{name}={CERT}" for name in NAMES)
# A download of apt that stalls would wait with no end.
WAIT = "RUN printf 'Acquire::http::Timeout \"20\";\\nAcquire::Retries \"3\";\\n' > /etc/apt/apt.conf.d/99wait"

# The version of uv behind each checksum, as its registry says. docs/terminal-bench.md makes these images.
UV = {"95f2aa1f": "0.12.7", "ba4857bf": "0.9.7"}

for path in glob.glob(f"{suite}/*/*/Dockerfile"):
    with open(path) as file:
        text = file.read()
    if CERT in text:
        continue
    text = re.sub(r"(?m)^FROM (python|node|ubuntu|debian)([:@])", r"FROM mirror.gcr.io/library/\1\2", text)
    text = re.sub(r"(?m)^FROM oven/", "FROM mirror.gcr.io/oven/", text)
    text = re.sub(r"ghcr\.io/astral-sh/uv@sha256:(\w{8})\w+", lambda found: f"tb-uv:{UV[found[1]]}", text)
    text = re.sub(r"(?m)^(FROM .*)$", lambda found: f"{found[1]}\n{TRUST}\n{WAIT}", text)
    with open(path, "w") as file:
        file.write(text)
    shutil.copy(certificate, f"{os.path.dirname(path)}/zz-proxy-ca.crt")
