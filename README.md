# FreeDWG Visualizer

Version en ligne : https://nilujien.github.io/FreeDWG_Visualizer/

Lit un fichier DWG directement dans le navigateur grâce à LibreDWG compilé en WebAssembly
(`@mlightcad/libredwg-web`) et affiche l'espace objet en 2D avec Three.js.

- `src/dwg.ts` : lecture du fichier (WebAssembly)
- `src/scene.ts` : conversion des entités en segments, triangles et textes, regroupés par calque
- `src/viewer.ts` : rendu WebGL, textes sur un canvas superposé, zoom et déplacement

Interface : onglets Objet / présentations (avec les fenêtres découpées à leur cadre), panneau des calques
(afficher ou masquer, conservé d'un onglet à l'autre), coordonnées sous le curseur.

Sélection : clic sur un objet (Maj ou Ctrl + clic pour ajouter ou retirer), Maj + glisser pour une fenêtre
(de gauche à droite : objets entièrement dedans ; de droite à gauche : objets qui touchent aussi), Échap pour effacer.
Les propriétés de l'objet (type, calque, couleur, longueur, rayon, texte, bloc…) s'affichent dans le panneau.

Commandes : molette = zoom autour du curseur, glisser = déplacement, double-clic ou « Ajuster » = toute l'emprise.
À l'ouverture, la vue enregistrée dans le fichier est utilisée, comme dans AutoCAD.
Aucun serveur : le fichier ne quitte pas le poste.

## Lancer

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # version statique dans dist/
```

Le bouton « Charger l'exemple » ouvre `public/samples/exemple.dwg` (fichier de test LibreDWG, AutoCAD 2018).
Le dernier fichier lu est disponible dans la console du navigateur sous `window.dwg`.

## AutoCAD Architecture

LibreDWG ne décode pas les objets AEC (murs, portes, fenêtres, espaces…). Le visualiseur les retrouve
dans le fichier (`src/dwg.ts`) et les dessine à partir de leurs **graphismes proxy**, la représentation
de secours qu'AutoCAD Architecture enregistre avec chaque objet (`src/proxy.ts`, d'après la spécification
DWG de l'Open Design Alliance). Le panneau « AutoCAD Architecture » liste les objets par type et signale
ceux qui n'ont pas de graphismes (fichier enregistré avec PROXYGRAPHICS = 0).

Certains fichiers (enregistrés par un logiciel sans le module Architecture) n'ont comme graphismes
qu'un cadre et le nom de la classe. Pour les murs droits, portes et fenêtres, la géométrie est alors
reconstruite à partir des données propres de l'objet (`src/aecGeometry.ts`) : le repère de placement
(origine et axes) et les cotes y sont repérables, même si le format n'est pas documenté. Chaque
hypothèse sur les cotes est vérifiée contre le cadre enregistré ; si rien ne correspond, l'objet
garde son cadre. Le sens d'ouverture des portes (côté des paumelles) est une supposition.

Limites : on voit la représentation enregistrée (en général le plan), le calque d'origine de ces objets
n'est pas lisible (ils sont regroupés par type), et les styles ou jeux de propriétés restent illisibles.

`public/samples/architecture.dwg` provient des fichiers de test du projet
[ACadSharp](https://github.com/DomCR/ACadSharp) (licence MIT).

## Vue 3D

Le bouton « 3D » affiche l'espace objet en perspective (glisser : tourner, clic droit ou Maj + glisser :
déplacer, molette : zoom, double-clic : tout voir), avec le même réglage des calques qu'en 2D (`src/viewer3d.ts`).

- Murs, portes et fenêtres AutoCAD Architecture reconstruits : volumes, avec ouvertures, allèges,
  linteaux, vantail et vitrage. Les hauteurs sont déduites des cotes de l'objet, sans garantie.
- Faces 3D, polylignes 3D, maillages polyfaces et polygonaux, lignes : à leurs vraies cotes Z.
- Objets avec une épaisseur (propriété « hauteur » d'AutoCAD) : extrudés.
- Le reste est posé à plat à son élévation. Les textes ne sont pas affichés en 3D.
- Les solides ACIS (3DSOLID, REGION, BODY) ne sont pas affichés : LibreDWG n'en décode pas la géométrie.

## Déploiement

Chaque push sur `main` construit le site et le publie sur GitHub Pages
(`.github/workflows/deploy.yml`). Les pull requests sont seulement construites, pour vérifier que le build passe.
Prérequis, une seule fois : *Settings → Pages → Source : GitHub Actions*.

## Licence

LibreDWG est sous GPLv3 : ce projet l'est donc aussi.
