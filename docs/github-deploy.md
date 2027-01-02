# Deploying production from GitHub

Two workflows, so no production secret has to live on a laptop or in a chat.
Both run from **Actions > Run workflow** on `main` and wait for your approval
(the `production` environment).

- **Deploy origin** publishes main to the AWS origin, which serves the app and
  the website. It needs only the AWS user below: no production env file, no
  Cloudflare token, and it writes and deletes no origin setting. Use it for
  anything that is not a Worker change (the website, the app's pages, server
  code the origin runs).
- **Production deploy** (below) deploys the Workers as well. It also needs
  `PRODUCTION_ENV_FILE` and `CLOUDFLARE_DEPLOY_TOKEN` in the environment.

## Production deploy (Workers and origin)

**Actions > Production deploy > Run workflow**
(branch `main`). It checks the release (a release that cannot start on the
origin fails before anything is uploaded: `scripts/origin-boot-check.ts`),
deploys the Workers, publishes the AWS origin, waits until the new build
answers, then tags `deploy-YYYY-MM-DD-<build>` and creates a GitHub release
listing the pull requests since the last deploy.

Tick **Preflight only** to build and check everything and deploy nothing. Run
that first after changing a secret.

## One-time setup

Settings > Environments > New environment, named `production`. Add yourself as
a required reviewer, so every deploy waits for an approval. Then add these
secrets to that environment (not to the repository):

| Secret | What it is | Where it comes from |
| --- | --- | --- |
| `PRODUCTION_ENV_FILE` | The whole production env file | The account secret of the same name, from any ytimesy chat: `printenv PRODUCTION_ENV_FILE \| gh secret set PRODUCTION_ENV_FILE --env production` |
| `CLOUDFLARE_DEPLOY_TOKEN` | Cloudflare token with Workers VPC access | Same: `printenv CLOUDFLARE_DEPLOY_TOKEN \| gh secret set CLOUDFLARE_DEPLOY_TOKEN --env production` |
| `SUPABASE_CA_CERT` | The database's CA certificate | `gh secret set SUPABASE_CA_CERT --env production < .secrets/supabase-ca.crt` |
| `ORIGIN_SETTINGS` | One line, `YTIMESY_ORIGIN_SET_DATABASE_URL=<the value of the origin's DATABASE_URL>` | The production database URL the origin uses |
| `APPLE_TEAM_ID`, `APPLE_SIGN_IN_KEY_ID`, `APPLE_SIGN_IN_PRIVATE_KEY` | Sign in with Apple in the phone app; all three or none | developer.apple.com > Keys: the key ID is in the `.p8` file's name, the private key is its text |
| `APPLE_PUSH_KEY_ID`, `APPLE_PUSH_PRIVATE_KEY` | The box of every agent on an iPhone's Lock Screen | The same page: a key with Apple Push Notifications service |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | An IAM user made for this workflow, never root | Below |

Never print these values. `gh secret set` reads them from standard input.

"Deploy origin" also needs two public values as environment **variables** (not
secrets), the analytics project token and host the web build embeds:
`VITE_POSTHOG_PROJECT_TOKEN` and `VITE_POSTHOG_HOST`.

### The AWS user

Create an IAM user (for example `ytimesy-github-deploy`) with this policy, and
make one access key for it. It can write the origin's release and settings and
nothing else (account id in the ARN below):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:PutParameter"],
      "Resource": "arn:aws:ssm:us-east-1:ACCOUNT_ID:parameter/ytimesy/origin*"
    },
    { "Effect": "Allow", "Action": "ssm:DescribeParameters", "Resource": "*" },
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject"],
      "Resource": "arn:aws:s3:::ytimesy-origin-releases/releases/*"
    },
    { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::ytimesy-origin-releases" },
    {
      "Effect": "Allow",
      "Action": ["logs:FilterLogEvents", "logs:DescribeLogStreams", "logs:GetLogEvents"],
      "Resource": ["arn:aws:logs:us-east-1:ACCOUNT_ID:log-group:/ytimesy/origin", "arn:aws:logs:us-east-1:ACCOUNT_ID:log-group:/ytimesy/origin:*"]
    }
  ]
}
```

The workflow never passes `--prune`, so it never deletes an origin setting
(`scripts/publish-origin.ts` keeps any setting the env file does not name). If
a preflight complains about a missing AWS permission, add exactly the one it
names.

## Who can use Mods

**Actions > Customization allowlist > Run workflow** (branch `main`). It sets
`YTIMESY_CUSTOMIZATION_USERS` on the origin (`*` for everyone, or emails and
user ids, comma-separated) and reloads that setting. The release does not
change. A later production deploy keeps the setting, because the env file does
not name it and the deploy does not prune.

## If a deploy goes wrong

The origin's instances roll back to the previous release by themselves when a
release fails its health check (about a minute), and the workflow's "Wait for
the new build" step then fails. To point the shared release pointer back at the
previous release, run `node --import tsx scripts/publish-origin.ts --rollback`
with AWS credentials (it changes nothing else).
