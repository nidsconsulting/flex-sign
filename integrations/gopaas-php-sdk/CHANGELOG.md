# Changelog — GoPaaS Sign PHP SDK

## Non publié (mise en production pilote, 2026-12)

### Changé (incompatible)

- **Valeurs des constantes d'en-têtes webhook** alignées sur les en-têtes réellement envoyés par le worker :

  | Constante | Avant | Maintenant |
  |---|---|---|
  | `Webhook::HEADER_SIGNATURE` | `X-Gopaas-Signature` | `X-Gopaas-Sign-Signature` |
  | `Webhook::HEADER_TIMESTAMP` | `X-Gopaas-Timestamp` | `X-Gopaas-Sign-Timestamp` |

  Un récepteur qui lit les en-têtes **par les constantes** n'a rien à changer. Un récepteur qui a écrit les noms en dur (ou lit `$_SERVER['HTTP_X_GOPAAS_SIGNATURE']`) doit passer à `HTTP_X_GOPAAS_SIGN_SIGNATURE` / `HTTP_X_GOPAAS_SIGN_TIMESTAMP` : les anciens noms n'ont jamais été envoyés par la plateforme.

### Ajouté

- `Webhook::HEADER_EVENT_ID` (`X-Gopaas-Sign-Event-Id`) : identifiant de l'événement, pour dédupliquer les livraisons (livraison « au moins une fois », réessais sur ≈ 8 h 30).
