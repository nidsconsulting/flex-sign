# pdf-signing (POC EU DSS)

Skeleton pour un futur service Java de scellement/vérification PAdES.

- **MVP** : non déployé, non appelé par `apps/worker`.
- Voir [`docs/poc/pades-dss.md`](../../docs/poc/pades-dss.md).

Structure prévue :

```text
src/main/java/net/gopaas/sign/pdf/
  Application.java
  SealController.java
  VerifyController.java
pom.xml  # dépendances eu.europa.ec.joinup.sd-dss
Dockerfile
```

Implémentation différée (GS-019).
