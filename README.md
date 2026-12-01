# SMTP Tester

Find out where an SMTP connection fails. SMTP Tester connects to your mail server
and reports the result of each step, from the greeting and TLS negotiation
through authentication and recipient acceptance.

## Run a test

With Node.js 18 or newer and npm installed, run the same command on Linux,
macOS, or Windows (x64 and ARM64). Replace the host and email addresses with
your own.

```sh
npx --yes @lahiru98s/smtp-tester --host=smtp.example.com --port=587 --sender=me@example.com --receiver=you@example.com
```

The first run fetches the package automatically. By default, the test checks
whether the server accepts the sender and recipient, then ends the session
without sending a message. To submit a test email, add `--send`.

You can also download a standalone executable from
[GitHub Releases](https://github.com/nooblk-98/smtp-tester/releases).

## TLS and authentication

For implicit TLS, typically on port 465, use `--port=465 --tls`. For STARTTLS,
typically on port 587, the CLI upgrades automatically when the server offers it.

If your server requires authentication, add `--user` and pipe the password from
your secret manager using `--password-stdin`. For example, replace
`your-secret-command` with the command that prints your SMTP password.

```sh
your-secret-command | npx --yes @lahiru98s/smtp-tester --host=smtp.example.com --port=465 --tls --user=me@example.com --password-stdin --sender=me@example.com --receiver=you@example.com
```

## Troubleshooting

Add `--verbose` to see each SMTP step. A connection failure points to the
network path, hostname, or port. If `AUTH` fails, check the credentials and
whether the server supports AUTH PLAIN. If `RCPT TO` fails, check the recipient
address and the server's relay rules.

A successful test exits with code `0`. An SMTP failure exits with code `1`,
and invalid arguments exit with code `2`. With `--send`, success means the
SMTP server accepted the message. Check the recipient's inbox to confirm delivery.

Run `npx --yes @lahiru98s/smtp-tester --help` for all options.
