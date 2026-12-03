# Bind OIDC users to issuer and subject

An OpenStudy User owns a private collection independently of how they sign in. In v1 each Instance uses either local passwords or a single OIDC provider; an OIDC Sign-in Identity binds to a User by verified issuer and subject, never by email. We chose this over mixed modes and email-based linking so address changes or reassignment cannot transfer collections, accepting that switching modes or identity namespaces requires an explicit migration rather than a configuration change.
