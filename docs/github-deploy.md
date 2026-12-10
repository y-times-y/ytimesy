# Deploying production from GitHub

Production is deployed by one GitHub workflow, so no production secret has to
live on a laptop or in a chat: **Actions > Production deploy > Run workflow**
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
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | An IAM user made for this workflow, never root | Below |

Never print these values. `gh secret set` reads them from standard input.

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
    { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::ytimesy-origin-releases" }
  ]
}
```

The workflow never passes `--prune`, so it never deletes an origin setting
(`scripts/publish-origin.ts` keeps any setting the env file does not name). If
a preflight complains about a missing AWS permission, add exactly the one it
names.

## If a deploy goes wrong

The origin's instances roll back to the previous release by themselves when a
release fails its health check (about a minute), and the workflow's "Wait for
the new build" step then fails. To point the shared release pointer back at the
previous release, run `node --import tsx scripts/publish-origin.ts --rollback`
with AWS credentials (it changes nothing else).
