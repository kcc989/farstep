# People: several users on one deployment

A deployment can have several people. Each person has a space of their own:
projects, chats, memory, model sign-ins (Credentials), environments,
preferences, skills and notifications. Nobody sees another person's space,
admins included. A shared project is in the organization's space, for the people
in it. What the deployment shares stays with the admins: who can sign in, the Git
hosts, Linear, Cloudflare, updates and the organization's keys.

## Roles

| Role   | Can                                                                                                                                                                                            |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin  | Everything a member can, plus: invite and remove people, change roles, set up sign-in methods, Git hosts, Linear and Cloudflare, update Farstep, and manage the organization's keys and limit. |
| Member | Use their own space, and share projects.                                                                                                                                                       |

The person who claims a deployment is its first admin. Their space is the
data the deployment already had, so a one-person deployment that upgrades
keeps everything: its old owner token becomes the admin's first device.

## Signing in

Sign-in runs on [better-auth](https://www.better-auth.com), inside the `Users`
Durable Object (its SQLite holds better-auth's tables and this deployment's
people, devices and invites). A finished sign-in is traded for a **device
token**: a random 256-bit token that the browser keeps and sends as its bearer
token, like the old owner token. The Mac app, the desktop and mobile shells
and the CLI use device tokens too. Settings > Account lists every
device and can remove one, which signs it out at once.

| Method       | Needs                                                                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Passkey      | Nothing. Added on Settings > Account by a device that is signed in. The passkey belongs to the web app's address (its hostname).                                    |
| Magic link   | `FARSTEP_EMAIL_FROM` (see below). Only sent to addresses of people here.                                                                                            |
| Cloudflare   | Cloudflare Access in front of the deployment, and a person whose login is linked (see "With Cloudflare Access").                                                    |
| GitHub       | An OAuth app; the admin pastes its client ID and secret on Settings > Team > Sign-in methods and addresses. Signs in the person whose email matches the GitHub one. |
| Google       | An OAuth client (Web application), the same way.                                                                                                                    |
| Device token | Made on Settings > Account > Signed in on, for an app or the CLI, or pasted on the sign-in page.                                                                    |

Nobody can sign up: better-auth's sign-up is off for every method. A person
exists only once an admin invites them.

## Inviting someone

Settings > Team > Invite someone: their email, a name and a role. The admin gets a
link (`<web>/#invite=<code>`), single use, valid for 7 days; with email on,
the person also gets it by email. Opening the link signs that browser in as
the person and opens Settings > Account, which asks them to add a passkey.
A browser that is signed in asks first, and staying signed in is the first choice.
Manage > New sign-in link, beside a person there, makes a new link for someone who lost their devices.

## Email (magic links and invite emails)

Set `FARSTEP_EMAIL_FROM` (for example `Farstep <signin@example.com>`) in
`.env` or as a repo variable and deploy. The sender's domain must be set up
for sending in Cloudflare Email Service; the deploy binds the Api to it with
that sender only. Unset, magic links are off and invites are links the admin
passes on.

## Addresses

Through the web Worker, the browser's address reaches the Api in the
`x-farstep-origin` header. Sign-in builds passkey, OAuth and magic-link URLs
from it, so the Users object only trusts addresses it knows: the one the
claim came from, each one an admin opens the app on, and the domain set at
deploy time (`FARSTEP_DOMAIN`). "Web addresses" in Settings > Team lists the first two. A
request naming another address cannot start a sign-in.

A browser keeps its device token per address, and a passkey belongs to one
address. So the sign-in page lists the deployment's other addresses
(`GET /auth-config`, which anyone who can reach the Api can read). A trusted
address links to `/sign-in-on?to=<origin>` on the other one. After a click
there, `POST /sign-in-code` makes a one-time code that works for two minutes,
and the new address takes it as an invite. A browser that is signed in at neither address stays on
the sign-in page of the second one, which then offers no way back: it would go round in a circle. The code is a sign-in, so the Api
makes it only for a trusted address. On an address it does not trust, the page
says so and shows the device token form.

## With Cloudflare Access

Access stays an outer gate when it is on: everyone must pass it before the
app's own sign-in. List each person's email in `FARSTEP_ACCESS_EMAIL`
(comma-separated) and deploy, or turn Access off (`FARSTEP_ACCESS=off`) once
people sign in with passkeys.

**Continue with Cloudflare** makes the Access login enough for one person: it signs them in on a new
phone with nothing else at hand. Farstep keeps the team, the application and the user id of their
Access token (`lib/AccessSignIn.ts`), and `POST /access-exchange` gives a device token only for a
token that Cloudflare signed for the same three. An Access login that is not linked opens the sign-in
page and no more.

The link is made by itself, from a request of a device that is signed in: a browser, or the Mac app
after its sign-in with the browser (`adopt`). A service token is no person and links nothing. It
happens only when the login is surely that person's: they are the only person here, or the login has
their email address. Without this rule, an admin who opens the invite of someone else in their own
browser would give their login to that person. Everyone else turns it on in Settings > Account.
There a person also turns it off, and then it stays off. When the Access application is made again,
its id changes, and each person turns this off and on again.

Without Access, the ways in that need no other device are a passkey, a magic link, GitHub and Google.
A sign-in to the Cloudflare account with a code (as for updates) is left out on purpose: anyone could
start one and ask the owner to approve it.

Shared thread links still work only for people
who pass Access.

## What is shared, and what is not

- Shared (first space, admin-managed): the GitHub App and its installations,
  other Git hosts, the Linear app and workspace, the Cloudflare connection, share links, provider model lists, the System
  One log. Every member's agents can use the repositories the GitHub App is
  installed on, so install it only on repositories everyone may use.
- The organization's space: shared projects, and the API keys that they run on. A shared project
  is open to everyone, or to the people that it names.
- Per person: everything else, also the project where Linear requests start
  their threads. A request goes to the person with the Linear user's email address,
  else to the first space.
  An address that a person wrote themselves counts only after a sign-in with it.
- Removing a person deletes their sign-ins and devices. Before that, it turns off the automations of
  their own projects and stops the threads there (when this fails, the person is still in the list, to try again), and what still runs reaches nothing
  (`close` in `Project.ts`). Shared projects go on. Their space's data
  stays in storage; inviting the same address again makes a new, empty space.
