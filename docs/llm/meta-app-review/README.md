# Meta App Review: instagram_business_manage_messages and instagram_business_manage_comments

App: **LRM Sosmed** (Instagram API with Instagram Login). Server:
`https://lrmsosmed.playgo.id`. Prepared 2026-12-16.

## 1. App settings to fill in (App Dashboard)

| Field | Value |
|---|---|
| Privacy Policy URL | `https://lrmsosmed.playgo.id/privacy` |
| Terms of Service URL | `https://lrmsosmed.playgo.id/terms` |
| User data deletion: Data Deletion Instructions URL | `https://lrmsosmed.playgo.id/data-deletion` |
| Instagram > API setup with Instagram login > Deauthorize callback URL | `https://lrmsosmed.playgo.id/meta/instagram/uninstall` |
| Instagram > API setup with Instagram login > Data deletion request URL | `https://lrmsosmed.playgo.id/meta/instagram/delete` |
| Webhooks > Callback URL | `https://lrmsosmed.playgo.id/webhooks/instagram` |
| Webhooks > Verify token | the token saved in LRMsmm under API & AI > Instagram real-time webhooks (it overrides `WEBHOOK_VERIFY_TOKEN` in the server `.env`); never post it in a group chat |
| Webhooks > Fields | `messages`, `comments` |

The deletion callbacks verify Meta's signed request with the app secret and
delete the account's token, direct messages, comments and statistics; the
status page `/data-deletion?code=…` confirms it (covered by `test/e2e.js`).

## 2. "How will this app use the permission?" (paste into the form)

**instagram_business_manage_messages**

> LRMsmm is an internal social media management tool used by the team of
> CV. SUKMEN SAMAYA PRATAMA to run its own brands' Instagram professional
> accounts.
> We use instagram_business_manage_messages to show customers' direct
> messages to those accounts in one shared inbox and to let a team member
> reply to them from LRMsmm, within Instagram's 24-hour messaging window. A
> person always writes and sends each reply; we do not send automated or
> promotional messages. Messages are only visible to team members assigned to
> that account and are deleted when the account is disconnected or a deletion
> request is received.

**instagram_business_manage_comments**

> We use instagram_business_manage_comments to show comments on our own
> accounts' posts in LRMsmm so the team can answer them, hide spam or abusive
> comments, and see which comments still need a reply. A person always writes
> and sends each reply. Comments are deleted from LRMsmm when the account is
> disconnected or a deletion request is received.

## 3. Screencast (one video, about 2–3 minutes, 1080p)

Record on the **live server** with a real Instagram professional test account
that you own. Meta's reviewers must see the real Instagram login and consent
screen, so do not use the simulation mode for the submission. Before
recording, from a second Instagram account send the test account a DM and
leave a comment on one of its posts, both within the last 24 hours.

Set the browser and Instagram to English. Use any screen recorder (OBS,
QuickTime, Windows Game Bar). Burn in or attach `captions-en.srt` (timings
below; adjust them to your recording), or upload the video to LRMsmm's
Video Editor with subtitles off and add the captions as overlays.

| Time | Action on screen | Caption |
|---|---|---|
| 0:00 | LRMsmm sign-in page; sign in | LRMsmm is an internal tool for managing our own Instagram professional accounts. |
| 0:10 | Sidebar > Companies & Accounts > + Connect account > Instagram | We connect an Instagram professional account with Instagram Login. |
| 0:20 | Instagram login page; sign in with the test account | The account owner signs in to Instagram. |
| 0:30 | Instagram consent screen; show the permission list, then Allow | The owner grants instagram_business_manage_messages and instagram_business_manage_comments. |
| 0:45 | Back in LRMsmm; the account appears as connected | The account is connected. |
| 0:55 | Sidebar > Messages; select the account; Refresh | instagram_business_manage_messages: incoming direct messages appear in the shared inbox. |
| 1:10 | Open the test conversation; show the customer's message | The team member opens a customer's message. |
| 1:20 | Type a reply; press Send; show "Message sent" | A team member writes and sends a reply. LRMsmm never sends automated messages. |
| 1:35 | On a phone, the second account shows the reply in Instagram | The customer receives the reply in Instagram. |
| 1:45 | Sidebar > Comments; select the account | instagram_business_manage_comments: comments on our posts are listed here. |
| 1:55 | Press Reply on the test comment; write a reply; send | A team member replies to a comment. |
| 2:10 | Instagram app shows the reply under the post | The reply is visible on Instagram. |
| 2:20 | Optional: Hide on a spam comment | Spam or abusive comments can be hidden. |
| 2:30 | End | Data is deleted when the account is disconnected or on Meta's deletion request. |

## 4. Reviewer access (form: "Test instructions")

Create a member for the reviewer in LRMsmm (Team & Access) with access to the
test account only, and give the reviewer that email and password in the form.
State: "Sign in at https://lrmsosmed.playgo.id, open Messages to see and reply
to DMs, and Comments to reply to comments. The connected test account is
@<test account>." Remove the member after the review.

## 5. After approval

The server subscribes every connected Instagram account automatically and
retries unsubscribed ones every 30 minutes; **API & AI > Instagram real-time
webhooks > Subscribe all accounts** does it at once. Each account shows
Subscribed, or the reason Meta refused. The public pages name the operator
**CV. SUKMEN SAMAYA PRATAMA** and contact **office@lrmcorporation.com**.
