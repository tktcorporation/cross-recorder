provider "github" {
  owner = "tktcorporation"
}

variable "apple_team_id" {
  type        = string
  description = "Non-secret Apple Developer Team ID."

  validation {
    condition     = can(regex("^[A-Z0-9]{10}$", var.apple_team_id))
    error_message = "Use the 10-character Apple Developer Team ID."
  }
}

resource "github_repository_environment" "macos_release" {
  repository        = "cross-recorder"
  environment       = "macos-release"
  can_admins_bypass = false

  deployment_branch_policy {
    protected_branches     = false
    custom_branch_policies = true
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "github_repository_environment_deployment_policy" "main" {
  repository     = github_repository_environment.macos_release.repository
  environment    = github_repository_environment.macos_release.environment
  branch_pattern = "main"
}

resource "github_actions_environment_variable" "apple_team_id" {
  repository    = github_repository_environment.macos_release.repository
  environment   = github_repository_environment.macos_release.environment
  variable_name = "APPLE_TEAM_ID"
  value         = var.apple_team_id
}
