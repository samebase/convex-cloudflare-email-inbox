// Setup stack for Mail. It declares the Convex project, its production deployment
// with the component's environment values, and the inbox of the component
// (@samebase/convex-cloudflare-email-inbox/alchemy): the Worker that receives
// mail, which the component ships and Alchemy bundles here, its R2 bucket,
// its sending domain and token, and the values that Worker and Convex share.
// The app is served by its Convex deployment through @samebase/convex-hosting, and
// .github/workflows/deploy.yml deploys it.
//
// Owner email and sign-up settings stay in the Convex dashboard. The stack
// creates sending credentials and writes the component's environment values.
//
// .github/workflows/infra.yml runs it: a plan and a drift report on every
// pull request that touches this file, a deploy on main. Run it from
// apps/mail. Locally it needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID
// in apps/mail/.env (a user token with
// Workers Scripts, Workers R2 Storage, Secrets Store, Email Routing rules,
// Zone read, DNS, Email Sending, Account API Tokens, Account Settings read)
// and the Convex CLI login:
//   npx alchemy plan --stage prod
//
// A fork changes the two values below.
import * as Convex from "@samebase/alchemy-convex";
import { EmailInbox } from "@samebase/convex-cloudflare-email-inbox/alchemy";
import { withRunRecord } from "@samebase/alchemy-kit/run-record";
import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const CONVEX_PROJECT = "mail";
const MAIL_ZONE = "json.md";

export default Alchemy.Stack(
  "samebase/convex-cloudflare-email-inbox/apps/mail",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), Convex.providers()),
    // The Cloudflare account's state store, with the run record that Samebase reads.
    state: withRunRecord(Cloudflare.state()),
  },
  Effect.gen(function* () {
    // In the team of the credential. Found by name when it has no state, then
    // by id. A delete of the project deletes all of its deployments and data.
    // Convex.Project retains by default; the explicit retain keeps that
    // visible here.
    const project = yield* Convex.Project("Project", {
      name: CONVEX_PROJECT,
    }).pipe(Alchemy.RemovalPolicy.retain());

    // The inbox Worker calls the site URL of the production deployment. It
    // comes from the project, not from the deployment, because the deployment
    // takes its env from the inbox. The rule is the one of Convex.Deployment:
    // https://<name>[.<region>].convex.cloud serves the site on .convex.site.
    const required = (value: string | undefined) =>
      value === undefined
        ? Effect.die(new Error(`Convex project ${CONVEX_PROJECT} has no production deployment.`))
        : Effect.succeed(value);
    const convexSiteUrl = project.prodDeploymentUrl.pipe(
      Output.mapEffect((url) =>
        required(url).pipe(
          Effect.map((found) => found.replace(/\.convex\.cloud$/, ".convex.site")),
        ),
      ),
    );
    const inbox = yield* EmailInbox("Mail", {
      convexSiteUrl,
      zone: MAIL_ZONE,
      sendingDomain: MAIL_ZONE,
    });

    // The existing deployment has code, so adoption is explicit. Hosting
    // deploys the code. The stack sets the four values that convex.config.ts
    // passes to components.mail.
    const production = yield* Convex.Deployment("Deployment", {
      project: { projectId: project.projectId },
      type: "prod",
      env: {
        MAIL_BRIDGE_SECRET: inbox.env.MAIL_BRIDGE_SECRET,
        MAIL_WORKER_URL: inbox.env.MAIL_WORKER_URL,
        CLOUDFLARE_EMAIL_API_TOKEN: inbox.env.CLOUDFLARE_EMAIL_API_TOKEN,
        CLOUDFLARE_EMAIL_ACCOUNT_ID: inbox.env.CLOUDFLARE_EMAIL_ACCOUNT_ID,
      },
    }).pipe(Alchemy.AdoptPolicy.adopt());

    // Tells Samebase that the installed component "mail" owns the Mail namespace.
    yield* Convex.bindComponent({
      deployment: production,
      component: "mail",
      namespace: inbox.worker.Namespace,
    });

    return { url: convexSiteUrl, inbox: { workerUrl: inbox.worker.url } };
  }),
);
