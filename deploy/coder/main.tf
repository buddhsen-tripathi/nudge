# Coder workspace template for the Nudge seller-ops environment.
#
# Every LLM call made from this workspace (the vault's strategist in `pnpm vault`,
# or the Archil-deployed vault, whose egress forwards to this gateway) goes through
# Coder's AI Gateway. Coder authenticates the workspace owner, enforces the model
# allowlist and keeps usage and audit records, so no provider key lives on the
# seller's machines.
#
#   coder templates push nudge -d deploy/coder
#
terraform {
  required_providers {
    coder  = { source = "coder/coder" }
    docker = { source = "kreuzwerker/docker" }
  }
}

variable "repo_url" {
  type        = string
  description = "Git URL of the Nudge repository"
  default     = ""
}

provider "docker" {}

data "coder_provisioner" "me" {}
data "coder_workspace" "me" {}
data "coder_workspace_owner" "me" {}

data "coder_parameter" "model" {
  name         = "nudge_model"
  display_name = "Strategist model"
  description  = "The model the vault's strategist may use; must also be allowed by the AI Gateway policy."
  type         = "string"
  default      = "anthropic/claude-sonnet-5.5"
  mutable      = true
  option {
    name  = "Claude Opus 5.5"
    value = "anthropic/claude-opus-5.5"
  }
  option {
    name  = "Claude Sonnet 5.5"
    value = "anthropic/claude-sonnet-5.5"
  }
  option {
    name  = "Claude Haiku 5.5"
    value = "anthropic/claude-haiku-5.5"
  }
}

locals {
  ai_gateway_url = "${data.coder_workspace.me.access_url}/api/v2/aibridge/openai/v1"
}

resource "coder_agent" "main" {
  arch = data.coder_provisioner.me.arch
  os   = "linux"
  dir  = "/home/coder/nudge"

  env = {
    # Read by src/vault/governance.ts: routes the strategist through Coder.
    CODER_AI_GATEWAY_URL = local.ai_gateway_url
    CODER_SESSION_TOKEN  = data.coder_workspace_owner.me.session_token
    NUDGE_MODEL          = data.coder_parameter.model.value
    GIT_AUTHOR_NAME      = coalesce(data.coder_workspace_owner.me.full_name, data.coder_workspace_owner.me.name)
    GIT_AUTHOR_EMAIL     = data.coder_workspace_owner.me.email
  }

  startup_script = <<-EOT
    set -e
    corepack enable >/dev/null 2>&1 || npm i -g pnpm
    if [ -n "${var.repo_url}" ] && [ ! -d /home/coder/nudge/.git ]; then
      git clone "${var.repo_url}" /home/coder/nudge
    fi
    cd /home/coder/nudge 2>/dev/null || exit 0
    [ -f .dev.vars ] || cp .dev.vars.example .dev.vars
    pnpm install --frozen-lockfile
    nohup pnpm vault >/tmp/vault.log 2>&1 &
    nohup pnpm dev --host 0.0.0.0 >/tmp/vite.log 2>&1 &
  EOT

  metadata {
    display_name = "Vault"
    key          = "vault"
    script       = "curl -fsS localhost:8788/info | jq -r '\"\\(.model_route) · \\(.liquidity_mode)\"' 2>/dev/null || echo down"
    interval     = 15
    timeout      = 3
  }
}

resource "coder_app" "desk" {
  agent_id     = coder_agent.main.id
  slug         = "desk"
  display_name = "Nudge Desk"
  url          = "http://localhost:5173"
  icon         = "/icon/widgets.svg"
  subdomain    = true
  share        = "owner"
}

resource "docker_volume" "home" {
  name = "coder-${data.coder_workspace.me.id}-home"
  lifecycle {
    ignore_changes = all
  }
}

resource "docker_container" "workspace" {
  count    = data.coder_workspace.me.start_count
  image    = "codercom/enterprise-node:ubuntu"
  name     = "coder-${data.coder_workspace_owner.me.name}-${lower(data.coder_workspace.me.name)}"
  hostname = data.coder_workspace.me.name
  entrypoint = ["sh", "-c", replace(coder_agent.main.init_script, "/localhost|127\\.0\\.0\\.1/", "host.docker.internal")]
  env        = ["CODER_AGENT_TOKEN=${coder_agent.main.token}"]
  host {
    host = "host.docker.internal"
    ip   = "host-gateway"
  }
  volumes {
    container_path = "/home/coder"
    volume_name    = docker_volume.home.name
  }
  # MongoDB for the desk in local development.
  # (Production uses MongoDB Atlas via the MONGODB_URI Worker secret.)
}

resource "docker_container" "mongo" {
  count = data.coder_workspace.me.start_count
  image = "mongo:8"
  name  = "coder-${data.coder_workspace.me.id}-mongo"
  network_mode = "container:${docker_container.workspace[0].id}"
}
