# Runbook tldcost — infrastructure and go-live

Applies to the CDK stacks in [`infra/`](../infra/README.md): `tldcost-cert` (us-east-1) and `tldcost` (site, default eu-west-1).
All infra deploys (`cdk bootstrap`, `cdk deploy`) run **locally, by the operator**, and never from CI. CI deploys only site content.

Placeholders: `<account>` = target account of the site, `<profile>` = local AWS profile for it. The DNS zone `tldcost.io` lives in a separate domains account and is maintained via PR in **the operator's zone repository**.

## Rules for every step

- Run each step on its own and **only after approval by the operator**.
- Keep the order. A step counts as done only when its check is green.

## Prerequisites

- [ ] IAM review of the current state completed
- [ ] OIDC provider `token.actions.githubusercontent.com` exists in the target account
- [ ] GitHub environment `production` with a branch policy that allows only `main`

## Go-live procedure

### 1. Bootstrap

Both regions (us-east-1 and eu-west-1) with qualifier `tldcost` and toolkit stack `CDKToolkit-tldcost`, bootstrap version 32. Run again only for a later update:

```bash
npm ci        # in the repo root
cd infra
npx cdk bootstrap aws://<account>/us-east-1 --qualifier tldcost --toolkit-stack-name CDKToolkit-tldcost --profile <profile>
npx cdk bootstrap aws://<account>/eu-west-1 --qualifier tldcost --toolkit-stack-name CDKToolkit-tldcost --profile <profile>
```

Check (both regions, expected `32`):

```bash
aws ssm get-parameter --name /cdk-bootstrap/tldcost/version --region us-east-1 --profile <profile> --query Parameter.Value --output text
aws ssm get-parameter --name /cdk-bootstrap/tldcost/version --region eu-west-1 --profile <profile> --query Parameter.Value --output text
```

### 2. NS switch (option B)

Switch the name servers of `tldcost.io` at the registrar to the Route 53 hosted zone `tldcost.io` **before** the certificate is requested. ACM validates only if the validation CNAMEs are in the zone that is currently authoritative.

Until step 6, the zone contains no A/AAAA records for `tldcost.io` and `www.tldcost.io`. **The site stays dark until the alias PR.** This is intentional for option B, because there is no web presence before that.

Beforehand, check at the current DNS provider whether it has records that must stay (e.g. MX or TXT). Carry these over via PR in the operator's zone repository before the NS are switched.

Check without the resolver cache (a normal `dig NS` can still show the old NS until the TTL expires):

```bash
# Delegation directly at the .io registry (expected: the four ns-….awsdns-… of the Route 53 zone)
dig +norec +noall +authority NS tldcost.io @a0.nic.io

# The Route 53 zone answers authoritatively (expected: flag aa, SOA with awsdns-hostmaster.amazon.com)
R53_NS=<one of the zone's four Route 53 NS, e.g. ns-123.awsdns-45.com>
dig +norec SOA tldcost.io @"$R53_NS"
```

`R53_NS` is needed again in 3c.

### 3. Certificate stack, CNAME PR, ISSUED

**3a. Deploy the certificate stack**

```bash
npx cdk deploy tldcost-cert --exclusively -c account=<account> --profile <profile>
```

CloudFormation creates the certificate and **waits** until ACM has validated it. The terminal stays open during this time. Run 3b and 3c in parallel in a second terminal.

The certificate covers `tldcost.io`, `www.tldcost.io` and the alternate domains in `infra/cdk.json` (today `tldcost.de` and `www.tldcost.de`). A fresh deploy of `tldcost-cert` (for example after an account move) waits until all four names are validated, so the validation CNAMEs of the alternate domains must be in their zone too. The values depend on the account: after an account move, read them in 3b and add the new ones.

**3b. Read the validation CNAMEs from `describe-certificate`**

Take the certificate ARN from the stack, not from `list-certificates`: there can be several certificates for `tldcost.io` there (e.g. leftovers of an earlier attempt, or for an alternate domain). This already works while the stack is still `CREATE_IN_PROGRESS`. If the result is empty or `None`, the certificate has not been created yet: wait briefly and repeat.

```bash
ARN=$(aws cloudformation describe-stack-resources --stack-name tldcost-cert --region us-east-1 --profile <profile> \
  --query "StackResources[?ResourceType=='AWS::CertificateManager::Certificate' && starts_with(LogicalResourceId, 'CertificateWithAlternates')].PhysicalResourceId | [0]" --output text)
aws acm describe-certificate --certificate-arn "$ARN" --region us-east-1 --profile <profile> \
  --query 'Certificate.DomainValidationOptions[].[DomainName,ResourceRecord.Name,ResourceRecord.Type,ResourceRecord.Value]' --output table
```

This returns four CNAMEs (for `tldcost.io`, `www.tldcost.io`, `tldcost.de` and `www.tldcost.de`); each goes into the zone of its domain.

**3c. CNAME PR in the operator's zone repository**

Add the CNAMEs as literal values via PR in the operator's zone repository and merge it. They stay in place permanently, so that ACM can renew the certificate automatically.

Check directly at the Route 53 zone (expected for each name: the ACM value `_….acm-validations.aws.`):

```bash
dig +norec +short CNAME <ResourceRecord.Name from 3b> @"$R53_NS"
```

**3d. Wait for ISSUED**

```bash
aws acm describe-certificate --certificate-arn "$ARN" --region us-east-1 --profile <profile> \
  --query 'Certificate.Status' --output text      # expected: ISSUED
```

After that, `cdk deploy tldcost-cert` completes successfully. If it times out before that and rolls back: first check the records (check from 3c), then repeat 3a.

### 4. Site stack with `-c certificateArn`

`SITE_REGION` is the region of the site stack: `siteRegion` from `cdk.json` (default `eu-west-1`). If you use a different region, use it everywhere.

```bash
SITE_REGION=eu-west-1
CERT_ARN=$(aws cloudformation describe-stacks --stack-name tldcost-cert --region us-east-1 --profile <profile> \
  --query "Stacks[0].Outputs[?OutputKey=='CertificateWithAlternatesArn'].OutputValue" --output text)
npx cdk deploy tldcost -c account=<account> -c siteRegion="$SITE_REGION" -c certificateArn="$CERT_ARN" --profile <profile>
```

Check (expected: `CREATE_COMPLETE`) and read the outputs:

```bash
aws cloudformation describe-stacks --stack-name tldcost --region "$SITE_REGION" --profile <profile> \
  --query 'Stacks[0].StackStatus' --output text
aws cloudformation describe-stacks --stack-name tldcost --region "$SITE_REGION" --profile <profile> \
  --query 'Stacks[0].Outputs' --output table
```

### 5. Outputs as environment secrets and variables of `production`

The three identifiers are **secrets**, because the Actions log prints every step's env and inputs and never masks variables (Archiv-Issue 132). Only the region is a variable:

| Name | Kind | Value |
|---|---|---|
| `DEPLOY_ROLE_ARN` | secret | Output `GithubDeployRoleArn` |
| `SITE_BUCKET` | secret | Output `SiteBucketName` |
| `DISTRIBUTION_ID` | secret | Output `DistributionId` |
| `DEPLOY_ROLE_ID` | secret | Unique ID of the deploy role (`AROA…`), see below |
| `AWS_REGION` | variable | `SITE_REGION` from step 4 (region of the site stack) |

For example with `gh secret set DEPLOY_ROLE_ARN --env production --repo chnet/tldcost` (the value is read from the prompt, not from argv), the same for `SITE_BUCKET`, `DISTRIBUTION_ID` and `DEPLOY_ROLE_ID`, and `gh variable set AWS_REGION --env production --repo chnet/tldcost --body '<SITE_REGION>'`.

`DEPLOY_ROLE_ID` is not a stack output. `configure-aws-credentials` logs the role unique ID on every deploy, and that ID encodes the account ID; `deploy.yml` masks it with this secret and stops without it. Read it with `aws iam get-role --role-name "${ROLE_ARN##*/}" --profile <profile> --query Role.RoleId --output text | tr -d '\n'` (with `ROLE_ARN` set to the output `GithubDeployRoleArn`) and pipe it straight into `gh secret set DEPLOY_ROLE_ID --env production --repo chnet/tldcost`, without echoing it. If the role is ever recreated, its unique ID changes: update the secret, otherwise the deploy fails after the log line was written, and delete that run's log.

Transition: `deploy.yml` reads `secrets.X || vars.X`, so an environment that still has the three values as variables keeps deploying, but those values then show in the first step's log. Once the secrets are set, delete the three variables.

Check (expected: four secrets by name, and the variable `AWS_REGION`):

```bash
gh secret list --env production --repo chnet/tldcost
gh variable list --env production --repo chnet/tldcost
```

Both jobs are defined **directly** in `.github/workflows/deploy.yml` (no reusable workflow, otherwise `job_workflow_ref` no longer matches). The job `build` (`contents: read`, no environment) runs `npm ci --ignore-scripts` and the site build and uploads `site/dist` as an artifact of the run (1 day). The job `deploy` has `environment: production` and only `permissions: id-token: write`; it downloads that artifact and runs only the sync and the invalidation, so no dependency code runs while the OIDC token exists. If a value is missing or malformed, `deploy` aborts with an error message before any AWS call.

### 6. Alias PR

A and AAAA records as ALIAS via PR in the operator's zone repository:

| Name | Type | Target |
|---|---|---|
| `tldcost.io` | A + AAAA (ALIAS) | Output `DistributionDomainName`, hosted zone `Z2FDTNDATAQYW2` |
| `www.tldcost.io` | A + AAAA (ALIAS) | Output `DistributionDomainName`, hosted zone `Z2FDTNDATAQYW2` |

From the merge on, the domain resolves to CloudFront. Until the first deploy, however, the bucket is empty, so the apex domain still responds with an error (403 or 404).

Check: `dig A tldcost.io +short` returns CloudFront addresses, and `curl -sI https://www.tldcost.io/x` returns 301 to `https://tldcost.io/x/`.

### 7. First deploy — only after approval of the legal notice (Impressum) and the privacy policy (Datenschutzerklärung)

The first run of `deploy.yml` starts only after the operator has approved the legal notice and the privacy policy.

```bash
gh workflow run deploy.yml --repo chnet/tldcost --ref main
```

For now, the only trigger is `workflow_dispatch`. Check: `curl -sI https://tldcost.io/` returns 200. A push trigger comes only after the first successful deploy, in a separate PR.

## Rollback

### Site content

1. **Standard: `git revert` + new deploy.** Revert the faulty commit on `main` via PR. Then start the **Deploy** workflow manually via `workflow_dispatch` on `main` (Actions → Deploy → Run workflow, or `gh workflow run deploy.yml --repo chnet/tldcost --ref main`). As long as `deploy.yml` has no push trigger, the merge does not trigger a deploy. Re-runs of old workflow runs are possible for only 30 days and are therefore not the standard path.

2. **Emergency, only by the operator:** Restore objects directly in the bucket, for example the placeholder or previous object versions from the versioned bucket. **Only the operator** can do this, with their own **SSO profile of the site account**. CI and other automated processes have no access to it.

   Old versions are kept for 90 days (at least the last 10). List the versions and copy the one you want as the new current version:
   ```bash
   aws s3api list-object-versions --bucket <bucket> --prefix <key> --region <SITE_REGION> --profile <SSO profile of the site account>
   aws s3api copy-object --bucket <bucket> --key <key> --copy-source '<bucket>/<key>?versionId=<id>' \
     --region <SITE_REGION> --profile <SSO profile of the site account>
   ```
   Alternatively, upload single files, e.g. the placeholder, with `aws s3 cp <file> s3://<bucket>/<key> --profile <SSO profile of the site account>`.

   Then invalidate:
   ```bash
   aws cloudfront create-invalidation --distribution-id <DistributionId> --paths '/*' --profile <SSO profile of the site account>
   ```
   Afterwards, bring the repo up to date via `git revert`, so that the repo and the bucket match again.

### Infrastructure

**Revert an infra change:** Revert the commit in `infra/` and run `cdk deploy` locally (step 3a or 4), after approval by the operator. Exception: a revert of the removal of certificate generation 1 does not bring the old certificate back; its deploy creates a NEW certificate for `tldcost.io` and `www.tldcost.io`, with new validation CNAMEs (step 3b).

## Alternate domain tldcost.de (blue/green certificate)

`alternateDomainNames` in `infra/cdk.json` lists `tldcost.de` and `www.tldcost.de`. They redirect with 301 to `https://tldcost.io/<path>` (one hop over https, two over http). Background: [`infra/README.md`](../infra/README.md#alternate-domains-bluegreen-certificate). Every `cdk diff`/`cdk deploy` below runs locally by the operator, after approval.

1. **Zone and registration:** zone `tldcost.de` with CAA in the domains account (PR in the zone repository), then the registration with the name servers of that zone.
2. **Merge** of the change with `alternateDomainNames`, once the delegation of `tldcost.de` is visible. From the merge until step 6, `cdk deploy tldcost` runs only as step 6.
3. **Diff and deploy the certificate stack.** The diff must show only additions (`CertificateWithAlternates…` and its output), nothing on `Certificate…`:

   ```bash
   cd infra
   npx cdk diff tldcost-cert -c account=<account> --profile <profile> --no-change-set
   npx cdk deploy tldcost-cert --exclusively -c account=<account> --profile <profile>
   ```

4. **Validation CNAMEs of generation 2** (second terminal, while step 3 waits):

   ```bash
   ARN2=$(aws cloudformation describe-stack-resources --stack-name tldcost-cert --region us-east-1 --profile <profile> \
     --query "StackResources[?ResourceType=='AWS::CertificateManager::Certificate' && starts_with(LogicalResourceId, 'CertificateWithAlternates')].PhysicalResourceId | [0]" --output text)
   aws acm describe-certificate --certificate-arn "$ARN2" --region us-east-1 --profile <profile> \
     --query 'Certificate.DomainValidationOptions[].[DomainName,ResourceRecord.Name,ResourceRecord.Type,ResourceRecord.Value,ValidationStatus]' --output table
   ```

   The rows of `tldcost.de` and `www.tldcost.de` go into a PR in the zone repository; the rows of `tldcost.io` and `www.tldcost.io` must equal the existing CNAMEs.
5. **ISSUED:** `aws acm describe-certificate --certificate-arn "$ARN2" --region us-east-1 --profile <profile> --query Certificate.Status --output text`. Step 3 then completes.
6. **Diff and deploy the site stack with generation 2.** Expected diff: aliases +2, viewer certificate, function code (`REDIRECT_HOSTS`), output description; nothing else:

   ```bash
   ARN1=$(aws cloudformation describe-stacks --stack-name tldcost-cert --region us-east-1 --profile <profile> \
     --query "Stacks[0].Outputs[?OutputKey=='CertificateArn'].OutputValue" --output text)   # history: that rollback no longer exists
   npx cdk diff tldcost -c account=<account> -c siteRegion="$SITE_REGION" -c certificateArn="$ARN2" --profile <profile> --no-change-set
   npx cdk deploy tldcost -c account=<account> -c siteRegion="$SITE_REGION" -c certificateArn="$ARN2" --profile <profile>
   ```

7. **Alias records** `tldcost.de` and `www.tldcost.de` (A + AAAA, ALIAS to `DistributionDomainName`) via PR in the zone repository.
8. **Check** (expected: `301` to `https://tldcost.io/…` with the trailing slash for directories and the query kept; over http first `301` to https on the same host; HSTS on the https redirect; `200` at the end):

   ```bash
   for scheme in http https; do for host in tldcost.de www.tldcost.de; do
     for path in / /methodik /methodik/ '/api/v1/all.json' '/tld/de/?sort=tco3'; do
       printf '%s ' "$scheme://$host$path"
       curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' --max-time 15 "$scheme://$host$path"
     done; done; done
   curl -sS -o /dev/null -D - https://tldcost.de/methodik | grep -i -E '^(HTTP|location|strict-transport)'
   dig +short CAA tldcost.de
   ```

**Generation 1 removed** (a separate change at the earliest a week after a successful check). Before its deploy, the operator checks two things:

1. The distribution uses generation 2: `aws cloudfront get-distribution-config --id <DistributionId> --query DistributionConfig.ViewerCertificate.ACMCertificateArn` returns the output `CertificateWithAlternatesArn`.
2. Generation 1 is not in use. Otherwise CloudFormation cannot delete it during the cleanup:

   ```bash
   ARN1=$(aws cloudformation describe-stack-resources --stack-name tldcost-cert --region us-east-1 --profile <profile> \
     --query "StackResources[?ResourceType=='AWS::CertificateManager::Certificate' && starts_with(LogicalResourceId, 'Certificate') && !starts_with(LogicalResourceId, 'CertificateWithAlternates')].PhysicalResourceId | [0]" --output text)
   aws acm describe-certificate --certificate-arn "$ARN1" --region us-east-1 --profile <profile> \
     --query Certificate.InUseBy   # expected: [] (empty); otherwise stop
   ```

Then diff (only `Certificate…` and the output `CertificateArn` are removed) and deploy `tldcost-cert`:

```bash
npx cdk diff tldcost-cert -c account=<account> --profile <profile> --no-change-set
npx cdk deploy tldcost-cert --exclusively -c account=<account> --profile <profile>
```

After that deploy there is no rollback to generation 1. Steps 1 to 8 above are the history of the switch; for a later change of the alternate domains see [`infra/README.md`](../infra/README.md#alternate-domains-bluegreen-certificate).
