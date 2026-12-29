# Sans côte

Application web qui cherche un trajet en voiture avec le moins d'arrêts en montée.

## Fonctionnement

1. Valhalla propose plusieurs trajets entre deux adresses.
2. OpenStreetMap donne les feux, stops, cédez-le-passage et ronds-points placés sur chaque trajet.
3. L'IGN donne l'altitude des 30 derniers mètres avant chaque arrêt, pour calculer la pente.
4. L'application redemande un trajet en interdisant les arrêts en montée, jusqu'à trois fois.
5. Elle garde le trajet qui en compte le moins, dans la limite du détour choisi.

Aucune clé, aucun compte, aucun coût. Les services sont gratuits et partagés : l'application est prévue pour un usage personnel.

## Mise en ligne

Settings > Pages > Source : « GitHub Actions ». Chaque modification sur `main` publie le site.

## Limites

Les bouchons, les priorités à droite et les panneaux absents d'OpenStreetMap ne sont pas pris en compte. Trajets limités à 80 km à vol d'oiseau, en France métropolitaine.

## Feux et panneaux

La publication télécharge les données OpenStreetMap d'Île-de-France chez Geofabrik ou OpenStreetMap France, chaque lundi et à chaque modification, puis en garde une copie dans `panneaux/`. Hors d'Île-de-France, l'application interroge le service public Overpass, parfois saturé.

## Fichiers

- `tools/panneaux.py` : extraction des feux et panneaux
- `core.js` : calcul des trajets, des arrêts et des pentes
- `app.js` : écran et carte
- `style.css`, `index.html` : présentation
- `vendor/leaflet` : bibliothèque de carte Leaflet (licence BSD)
- `fonts` : police Overpass (licence OFL)
