"""Platform-owned capability catalogue. Skill declarations never select packages or grant network."""
from __future__ import annotations

import hashlib
import json
from copy import deepcopy
from pathlib import Path

from .skill_metadata import parse_skill_frontmatter
from .sandbox_runtime import SandboxRuntimeError

CATALOG_VERSION = 3
# Each capability is satisfied by any complete provider group.
CAPABILITIES = {
    "text.markdown": [["markdown"]],
    "image.barcode": [["python-barcode"]],
    "data.xml": [["defusedxml"]],
    "pdf.read": [["pymupdf"], ["pypdf"], ["pdfplumber"]],
    "pdf.render": [["pymupdf"], ["pdftoppm"]],
    "pdf.write": [["pymupdf"], ["reportlab"]],
    "pdf.annotate": [["pymupdf"], ["pypdf", "reportlab"]],
    "office.docx": [["python-docx"]],
    "office.xlsx": [["openpyxl"]],
    "office.pptx": [["python-pptx"]],
    "office.convert": [["libreoffice"]],
    "image.basic": [["Pillow"]],
    "image.qr": [["qrcode"]],
    "data.tabular": [["pandas"]],
    "media.convert": [["ffmpeg"]],
    "fonts.cjk": [["fonts.cjk"]],
}


def capability_requirements(skill_md: str, manifest: dict) -> dict:
    frontmatter = parse_skill_frontmatter(skill_md)
    spec = manifest.get("spec") if isinstance(manifest.get("spec"), dict) else {}
    declared = []
    for source in (frontmatter, spec):
        value = source.get("capabilities", [])
        if not isinstance(value, list) or len(value) > 32 or any(not isinstance(x, str) or not x or len(x) > 80 for x in value):
            raise ValueError("capabilities must be an array of at most 32 non-empty capability names")
        declared.extend(value)
    # Inference is advisory only: examples/negated prose must not block a task.
    lower = skill_md.casefold()
    hints = set()
    for needle, capabilities in {
        "pdf": ["pdf.read", "pdf.render"], "docx": ["office.docx"],
        "xlsx": ["office.xlsx"], "pptx": ["office.pptx"],
        "中文": ["fonts.cjk"],
    }.items():
        if needle in lower:
            hints.update(capabilities)
    return {"declared_capabilities": sorted(set(declared)), "inferred_capabilities": sorted(hints - set(declared))}


def resolve_capabilities(providers: dict) -> list[str]:
    return sorted(name for name, groups in CAPABILITIES.items()
                  if any(all(providers.get(key, {}).get("available") is True for key in group) for group in groups))


def _requested(skill_contexts):
    return sorted({cap for ctx in skill_contexts
                   for key in ('declared_capabilities', 'inferred_capabilities', 'prepared_capabilities')
                   for cap in ctx.get('runtime_requirements', {}).get(key, [])})


def _providers(requested):
    return sorted({p for cap in requested for group in CAPABILITIES.get(cap, []) for p in group})


_INVENTORY_FIELDS = ('schema_version', 'image_id', 'python', 'architecture', 'providers', 'python_distributions')


def probe_receipt(inventory, spec):
    """Detect stale or incomplete build output. This is not an execution permission."""
    values = {k: inventory.get(k) for k in _INVENTORY_FIELDS}
    values.update(catalog=CATALOG_VERSION, spec=spec)
    return hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()


def reuse_image_probe(sandbox, skill_contexts, prepared):
    """Reuse only a complete image probe in a fresh, immutable, single-Skill sandbox."""
    if len(skill_contexts) != 1 or prepared is None or prepared.status != 'ready':
        return None
    attrs = getattr(getattr(sandbox, "container", None), "attrs", None) or {}
    image = attrs.get("Image")
    if (not image or image != prepared.image_id or not (attrs.get("HostConfig") or {}).get("ReadonlyRootfs")
            or any(m.get("Destination") not in ("/workspace", "/tmp") for m in attrs.get("Mounts", []))):
        return None
    spec, inventory = prepared.spec, prepared.inventory or {}
    if (not isinstance(spec, dict) or not all(k in inventory for k in _INVENTORY_FIELDS)
            or inventory.get("image_id") != image or inventory.get("schema_version") != 1
            or inventory.get("cleanup_requested") or not inventory.get("probe_receipt")
            or inventory["probe_receipt"] != probe_receipt(inventory, spec)):
        return None
    from .environment_preparation import environment_spec
    from .python_dependencies import requirements_satisfied
    try:
        expected = environment_spec(spec['capabilities'], spec['base_image'], layout=spec.get('layout'),
                                    python_requirements=spec.get('python_requirements'),
                                    python_imports=spec.get('python_imports'))
        if (expected != spec or not isinstance(inventory.get("python_distributions"), dict)
                or not requirements_satisfied(spec.get("python_requirements", []), inventory)
                or (spec.get("python_imports") and not inventory.get("python_imports_verified"))):
            return None
    except (KeyError, ValueError, TypeError):
        return None
    requested = _requested(skill_contexts)
    providers = inventory.get("providers")
    if not isinstance(providers, dict) or not set(requested).issubset(spec["capabilities"]):
        return None
    chosen = _providers(requested)
    if any(not isinstance(providers.get(k), dict) or type(providers[k].get('available')) is not bool
           for k in chosen):
        return None
    selected = {k: providers[k] for k in chosen}
    if not set(requested).issubset(resolve_capabilities(selected)):
        return None
    payload = {k: inventory[k] for k in _INVENTORY_FIELDS if k != "providers"}
    payload.update(providers=selected, probe_source="prepared_image")
    return _for_task(deepcopy(payload), sandbox, skill_contexts, requested)


async def preflight_environment(sandbox, skill_contexts: list[dict]) -> dict:
    # -I excludes workspace/PYTHONPATH packages; only the platform image is probed.
    script = Path(__file__).with_name("environment_probe.py").read_text(encoding="utf-8")
    requested = _requested(skill_contexts)
    if skill_contexts:
        providers = _providers(requested)
        script = 'SELECTED_PROVIDERS=' + repr(providers) + '\n' + script
    result = await sandbox.command(["python3", "-I", "-c", script], cwd="/workspace", timeout_seconds=90, allow_large_arguments=True)
    try:
        payload = json.loads(result.stdout)
        if (result.exit_code or not isinstance(payload.get("providers"), dict)
                or payload.get("schema_version") != 1
                or any(not isinstance(value, dict) or type(value.get('available')) is not bool
                       for value in payload['providers'].values())):
            raise ValueError("Invalid environment probe")
    except (ValueError, TypeError, AttributeError) as exc:
        raise SandboxRuntimeError("SANDBOX_ENVIRONMENT_PROBE_FAILED", "Could not verify the platform runtime environment") from exc
    return _for_task(payload, sandbox, skill_contexts, requested)


def _for_task(payload, sandbox, skill_contexts, requested):
    payload["catalog_version"] = CATALOG_VERSION
    container = getattr(sandbox, "container", None)
    payload["image_id"] = (getattr(container, "attrs", {}) or {}).get("Image")
    payload["inventory_digest"] = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
    payload["capabilities"] = resolve_capabilities(payload["providers"])
    payload["requested_capabilities"] = requested
    payload["requestable_capabilities"] = sorted(CAPABILITIES)
    payload["network_enabled"] = bool(sandbox.network_enabled)
    from .config import settings
    payload["environment_upgrade_supported"] = settings.environment_preparation_enabled
    missing = sorted({name for ctx in skill_contexts for name in ctx.get("runtime_requirements", {}).get("declared_capabilities", [])} - set(payload["capabilities"]))
    if missing:
        raise SandboxRuntimeError("SANDBOX_DEPENDENCY_MISSING", "Declared capabilities unavailable: " + ", ".join(missing) + ". Ask the platform administrator to prepare a compatible runtime; task network permission is unchanged.")
    return payload
