#!/usr/bin/env python3
"""Deploys the backend to one Google Compute Engine VM, with HTTPS through Caddy.

    python3 scripts/deploy/deploy_gcp.py deploy  --project ID
    python3 scripts/deploy/deploy_gcp.py destroy --project ID

Safe to run again: existing resources, swap, packages and the VM's .env are reused.
The image is built on this machine, because the free VM is too small to build it.
"""

import argparse
import getpass
import ipaddress
import json
import os
import shlex
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
IMAGE = "document-review-node"
FREE_REGIONS = ("us-west1", "us-central1", "us-east1")

# Runs on the VM. Every step checks first, so a second run changes nothing.
PREPARE_VM = r"""
set -euo pipefail
if [ ! -f /swapfile ]; then
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
fi
sudo swapon --show=NAME --noheadings | grep -qx /swapfile || sudo swapon /swapfile
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
  sudo sh /tmp/get-docker.sh
fi
if ! command -v caddy >/dev/null; then
  sudo apt-get update
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y caddy
fi
mkdir -p ~/app
"""

START_APP = r"""
set -euo pipefail
cd ~/app
sudo docker compose up -d --no-build api worker
for _ in $(seq 1 60); do
  if curl -fsS http://localhost:3000/health >/dev/null 2>&1; then
    echo "The API is healthy on the VM."
    exit 0
  fi
  sleep 5
done
sudo docker compose ps -a
sudo docker compose logs --tail=40 migrate api
echo "The API did not become healthy." >&2
exit 1
"""


class DeployError(Exception):
    pass


def say(message):
    print(f"\n==> {message}", flush=True)


def run(command, *, capture=False, input_text=None, check=True):
    """Runs a command without a local shell. Secrets go through input_text, never the arguments."""
    result = subprocess.run(command, input=input_text, text=True, capture_output=capture, cwd=ROOT)
    if check and result.returncode != 0:
        detail = (result.stderr or "").strip() if capture else ""
        raise DeployError(f"Command failed: {shlex.join(command)}\n{detail}")
    return result


def confirm(question, expected="yes"):
    if input(f"{question}\nType '{expected}' to continue: ").strip() != expected:
        raise DeployError("Stopped. Nothing further was changed.")


class Cloud:
    def __init__(self, project, zone, name):
        self.project, self.zone, self.name = project, zone, name
        self.firewall = f"{name}-web"

    def gcloud(self, *args, **options):
        return run(["gcloud", *args, f"--project={self.project}"], **options)

    def exists(self, *args):
        """Lists instead of describing, so a login or permission error is not read as 'missing'."""
        return bool(self.gcloud(*args, "--format=value(name)", capture=True).stdout.strip())

    def instance_exists(self):
        return self.exists(
            "compute", "instances", "list", f"--filter=name={self.name} AND zone:{self.zone}"
        )

    def firewall_exists(self):
        return self.exists("compute", "firewall-rules", "list", f"--filter=name={self.firewall}")

    def ssh_command(self, command):
        return [
            "gcloud", "compute", "ssh", self.name, f"--zone={self.zone}",
            f"--project={self.project}", f"--command={command}",
        ]  # fmt: skip

    def ssh(self, command, **options):
        return run(self.ssh_command(command), **options)

    def script(self, text):
        self.ssh("bash -s", input_text=text)

    def copy(self, source, target):
        self.gcloud("compute", "scp", str(source), f"{self.name}:{target}", f"--zone={self.zone}")

    def public_ip(self):
        result = self.gcloud(
            "compute", "instances", "describe", self.name, f"--zone={self.zone}",
            "--format=value(networkInterfaces[0].accessConfigs[0].natIP)", capture=True,
        )  # fmt: skip
        return str(ipaddress.IPv4Address(result.stdout.strip()))


def preflight(commit):
    say("Checking this computer")
    for command in (["gcloud", "--version"], ["docker", "info"], ["git", "--version"]):
        try:
            run(command, capture=True)
        except FileNotFoundError:
            raise DeployError(f"{command[0]} is not installed.") from None
    account = run(
        ["gcloud", "auth", "list", "--filter=status:ACTIVE", "--format=value(account)"],
        capture=True,
    ).stdout.strip()
    if not account:
        raise DeployError("Not logged in. Run: gcloud auth login")
    sha = run(["git", "rev-parse", "--verify", f"{commit}^{{commit}}"], capture=True).stdout.strip()
    print(f"Deploying commit {sha[:7]}. Uncommitted changes are not included.")
    return sha


def create_resources(cloud, machine_type):
    say("Creating the VM and firewall rule")
    # Enabled up front: otherwise gcloud asks inside a captured command, which looks like a hang.
    cloud.gcloud("services", "enable", "compute.googleapis.com")
    if cloud.instance_exists():
        print(f"Reusing the VM '{cloud.name}'. Its size and disk are not changed.")
    else:
        cloud.gcloud(
            "compute", "instances", "create", cloud.name, f"--zone={cloud.zone}",
            f"--machine-type={machine_type}", "--image-family=debian-12",
            "--image-project=debian-cloud", "--boot-disk-size=30GB",
            "--boot-disk-type=pd-standard", f"--tags={cloud.name}",
        )  # fmt: skip
    if cloud.firewall_exists():
        print(f"Reusing the firewall rule '{cloud.firewall}'.")
    else:
        cloud.gcloud(
            "compute", "firewall-rules", "create", cloud.firewall,
            "--allow=tcp:80,tcp:443", f"--target-tags={cloud.name}",
        )  # fmt: skip


def wait_for_ssh(cloud):
    """The first connection stays interactive, because gcloud may ask to create an SSH key."""
    say("Waiting for SSH")
    for _ in range(12):
        if cloud.ssh("true", check=False).returncode == 0:
            return
        time.sleep(10)
    raise DeployError("Could not connect to the VM over SSH.")


def build_and_send(cloud, sha, workdir):
    say("Building the image on this computer (a few minutes)")
    source = workdir / "source"
    source.mkdir()
    archive = workdir / "source.tar"
    run(["git", "archive", f"--output={archive}", sha])
    run(["tar", "-xf", str(archive), "-C", str(source)])
    tag = f"{IMAGE}:deploy-{sha[:7]}"
    run(["docker", "build", "--platform=linux/amd64", "--target=node", "-t", tag, str(source)])

    say("Sending the image to the VM (depends on your upload speed)")
    if cloud.ssh(f"sudo docker image inspect {tag}", capture=True, check=False).returncode == 0:
        print("The VM already has this image.")
    else:
        send_image(cloud, tag)
    cloud.ssh(f"sudo docker tag {tag} {IMAGE}:latest")
    cloud.copy(source / "docker-compose.yml", "app/docker-compose.yml")


def send_image(cloud, tag):
    """Streams docker save through gzip to docker load, without writing a large file."""
    save = subprocess.Popen(["docker", "save", tag], stdout=subprocess.PIPE)
    pack = subprocess.Popen(["gzip", "-1"], stdin=save.stdout, stdout=subprocess.PIPE)
    save.stdout.close()
    load = subprocess.run(cloud.ssh_command("gunzip | sudo docker load"), stdin=pack.stdout)
    pack.stdout.close()
    if any([load.returncode, pack.wait(), save.wait()]):
        raise DeployError("Sending the image failed. Run the script again.")


def write_env(cloud, replace):
    say("Setting the Groq key on the VM")
    if not replace and cloud.ssh("test -s app/.env", check=False).returncode == 0:
        print("Keeping the existing .env. Use --new-key to replace it.")
        return
    key = os.environ.get("DEPLOY_GROQ_API_KEY") or getpass.getpass(
        "New Groq API key (input is hidden): "
    )
    key = key.strip()
    if not key or any(character.isspace() for character in key):
        raise DeployError("The key is empty or contains spaces.")
    cloud.ssh("umask 077 && cat > app/.env", input_text=f"GROQ_API_KEY={key}\n")


def configure_https(cloud, host):
    say(f"Setting up HTTPS for {host}")
    caddyfile = f"{host} {{\n    reverse_proxy 127.0.0.1:3000\n}}\n"
    cloud.ssh("sudo tee /etc/caddy/Caddyfile >/dev/null", input_text=caddyfile)
    cloud.ssh("sudo systemctl enable caddy && sudo systemctl restart caddy")


def status_of(url):
    try:
        with urllib.request.urlopen(url, timeout=10) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code
    except OSError:
        return None


def verify_public(host):
    say("Checking the public address")
    for _ in range(36):
        if status_of(f"https://{host}/health") == 200:
            break
        time.sleep(5)
    else:
        raise DeployError(
            f"https://{host}/health did not answer within about 3 minutes or more.\n"
            "On the VM, run: sudo journalctl -u caddy -n 50"
        )
    if status_of(f"https://{host}/dev/overview") != 404:
        raise DeployError("/dev/overview did not return 404. The dashboard must stay off.")
    print("HTTPS works and the developer dashboard is off.")


def vercel_config(host):
    return {
        "$schema": "https://openapi.vercel.sh/vercel.json",
        "buildCommand": "pnpm turbo run build --filter=@document-review/web",
        "outputDirectory": "apps/web/dist",
        "rewrites": [
            {"source": "/api/:path*", "destination": f"https://{host}/:path*"},
            {"source": "/(.*)", "destination": "/index.html"},
        ],
        # A cached response would freeze the status that the page is polling.
        "headers": [
            {
                "source": "/api/(.*)",
                "headers": [{"key": "x-vercel-enable-rewrite-caching", "value": "0"}],
            }
        ],
    }


def write_vercel(host):
    say("Writing vercel.json")
    path = ROOT / "vercel.json"
    content = json.dumps(vercel_config(host), indent=2) + "\n"
    if path.exists() and path.read_text() != content:
        confirm("vercel.json already exists and is different. Replace it?")
    path.write_text(content)
    print(f"Wrote {path}")


def deploy(cloud, args):
    region = cloud.zone.rsplit("-", 1)[0]
    free_shape = args.machine_type == "e2-micro" and region in FREE_REGIONS
    sha = preflight(args.commit)

    print(f"\nProject: {cloud.project}\nVM: {cloud.name} ({args.machine_type}, {cloud.zone})")
    print("Disk: 30 GB pd-standard\nOpens ports 80 and 443 to the internet.")
    if not free_shape:
        print("WARNING: this size or region is outside Always Free. It uses credit or costs money.")
    print("This script cannot guarantee a zero bill. Check public IP and traffic prices.")
    print("The app has NO LOGIN: anyone with the address can read, upload and review documents,")
    print("and use your Groq quota. Use sample data and a key without paid billing.")
    confirm("Create or update these resources?")

    create_resources(cloud, args.machine_type)
    wait_for_ssh(cloud)
    say("Preparing the VM: swap, Docker and Caddy")
    cloud.script(PREPARE_VM)
    with tempfile.TemporaryDirectory(prefix="doc-review-deploy-") as workdir:
        build_and_send(cloud, sha, Path(workdir))
    write_env(cloud, args.new_key)
    say("Starting the app")
    cloud.script(START_APP)
    ip = cloud.public_ip()
    host = args.domain or f"{ip.replace('.', '-')}.sslip.io"
    if args.domain:
        print(f"{host} must already have a DNS A record pointing to {ip}.")
    configure_https(cloud, host)
    verify_public(host)
    write_vercel(host)

    say("Backend deployed")
    print(f"API: https://{host}/health")
    print(
        "\nFrontend, which this script does not do:\n"
        "  1. Review, commit and push vercel.json.\n"
        "  2. In Vercel, import the repository and keep the root directory.\n"
        "  3. Deploy, then test upload, review and a page refresh.\n"
        "The address changes if the VM's IP changes. Run the script again if it does."
    )


def destroy(cloud):
    preflight("HEAD")
    print(f"\nThis permanently deletes the VM '{cloud.name}' in {cloud.zone}, its boot disk with")
    print(f"ALL deployed data, and the firewall rule '{cloud.firewall}'. It cannot be undone.")
    confirm("Delete them?", expected=f"delete {cloud.name}")
    if cloud.instance_exists():
        cloud.gcloud(
            "compute", "instances", "delete", cloud.name, f"--zone={cloud.zone}",
            "--delete-disks=all", "--quiet",
        )  # fmt: skip
    if cloud.firewall_exists():
        cloud.gcloud("compute", "firewall-rules", "delete", cloud.firewall, "--quiet")
    print("Deleted. Check the console for any disk or reserved IP you created separately.")


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("action", choices=["deploy", "destroy"])
    parser.add_argument("--project", required=True, help="GCP project ID")
    parser.add_argument("--zone", default="us-central1-a")
    parser.add_argument("--name", default="doc-review", help="VM name")
    parser.add_argument("--machine-type", default="e2-micro", help="e2-medium on trial credit")
    parser.add_argument("--commit", default="20bcdb4", help="Git commit to deploy")
    parser.add_argument("--domain", help="Your own domain. Default: <ip>.sslip.io")
    parser.add_argument("--new-key", action="store_true", help="Replace the Groq key on the VM")
    args = parser.parse_args()

    cloud = Cloud(args.project, args.zone, args.name)
    try:
        if args.action == "deploy":
            deploy(cloud, args)
        else:
            destroy(cloud)
    except DeployError as error:
        sys.exit(f"\nERROR: {error}")
    except (KeyboardInterrupt, EOFError):
        sys.exit("\nStopped. Resources already created still exist.")


if __name__ == "__main__":
    main()
