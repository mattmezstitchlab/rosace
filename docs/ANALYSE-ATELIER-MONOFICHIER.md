# Analyse d'un atelier monofichier et portage dans ROSACE (décembre 2026)

## Objet

Un prototype d'atelier de broderie complet, livré en **un seul fichier HTML** (~5 500 lignes, JavaScript non typé, sans tests), a été soumis à l'équipe avec la question : que pourrait-il apporter à ROSACE ? Ce document formalise l'analyse comparative, la décision prise et le portage réalisé.

## Ce que c'est

Un produit parallèle, fonctionnel, autonome : convertisseur photo → patron, motifs procéduraux (rosaces, lotus, soleil, papillon, cœur, feuille, flocon), rendu textile photoréaliste, édition de grille, mode broderie animé, exports (dont un writer PDF natif), bibliothèque de projets avec originaux dans IndexedDB, liens de partage compressés. Toutes les conversions y sont locales (aucun serveur).

## Apports identifiés

| Apport du prototype | État dans ROSACE avant portage |
|---|---|
| Convertisseur photo riche : contraste, luminosité, saturation, tramage (Floyd–Steinberg), retrait de fond par diffusion avec tolérance, rotation/miroir, cadrage entier/carré/rond avec décalage | `import-photo.ts` : largeur, nombre de fils, blancs, confettis — rigoureux (moyenne en lumière linéaire, ΔE2000) mais peu d'outils |
| Rendu textile photoréaliste (tambour bois avec visserie, toile tissée, sprites de croix avec dégradés de fil) | `paint.ts` + `hoop.ts` : corrects, bien plus simples |
| Mode simulation broderie (lecture/pause animée, ordre par couleur/spirale/ligne, temps restant) | Suivi de progression et fil conducteur, mais aucun lecteur animé |
| Édition de grille (crayon, gomme, pipette, annuler/rétablir sur les cases) | Réglages de recette uniquement, pas de peinture de cases |
| Export PDF natif multipage (couverture fiche technique + planches A4, blocs de 10) | `worksheetHtml` + impression navigateur |
| Originaux conservés (IndexedDB) et reconversion avec réglages mémorisés | Conversion photo à sens unique |
| Liens de partage portant la grille complète (gzip + base64url) | `#r=` limité aux recettes ; les imports passent par le JSON v3 |
| Imports étendus : HEIC, TIFF, SVG assaini, PDF multipages comme image, collage, drag & drop | Photo : PNG/JPG/WebP ; PDF : lecture de patron |
| Motifs figuratifs (papillon, cœur, branche, flocon) | 6 familles géométriques protégées, pas de sujets figuratifs |

## Doublons avec l'existant

Le prototype recrée en moins rigoureux : le nuancier DMC (les docs signalent déjà 11 teintes historiques en écart ΔE > 10 — toute réconciliation est un chantier à part), les harmonies, la couronne DMC, la fiche fournitures (`materials.ts` distingue métrage aiguille et métrage brins, ce que le prototype ne fait pas), les réglages toile/brins/marge, la bibliothèque et les favoris, l'annuler/rétablir, le générateur de variation (`generateVariation`/`setSeed` existent déjà), l'a11y de base.

## Points de vigilance

- **Injection CSV** : le prototype quote les cellules mais ne neutralise pas les préfixes `=`, `+`, `-`, `@` — l'audit `robustesse` du dépôt l'exige.
- **Dépendances CDN à l'exécution** (pdf.js d'une autre version, heic2any, pako, utif, Google Fonts) : incompatible avec le projet de CSP et avec le bundle sans réseau.
- **Modèle de données incompatible** (cartes base36, `codedCell`) : chaque fonction portée exige un adaptateur vers `StitchWork` et les empreintes.
- JavaScript non typé, tout inline, aucune couverture de tests — inacceptable en l'état dans `src/`.

## Décision

**Ne pas remplacer, greffer par modules** dans l'architecture TypeScript existante, en protégeant le périmètre historique (`generateRosace`, `StitchWork`, recettes, empreintes, catalogue DMC, broderie, exports). Chaque module porté respecte les règles de la maison : TypeScript strict, tests Node dédiés, aucune dépendance réseau ajoutée, rapports honnêtes (valeurs d'écran annoncées comme telles).

## Portage réalisé (cette branche)

**Module 1 — Convertisseur photo avancé** (`src/lib/import-photo.ts`, interface `src/components/ImportPdf.tsx`) :

- `prepareSource` : rotation par quarts de tour, miroir horizontal, cadrage entier / carré / disque inscrit avec décalage, réglages de contraste, luminosité et saturation, retrait du fond uni depuis les bords (couleur dominante des bords + diffusion par tolérance).
- `photoGrid` : tramage des dégradés (Floyd–Steinberg en serpentin entre les cases, erreur bornée), format rond (les coins restent à la toile nue), rapport de couleurs inchangé en honnêteté (la moyenne de la photo reste celle des pixels, non celle du tramage).
- `normalizePhotoOptions` : chaque valeur est bornée (`PHOTO_LIMITS` étendu), les défauts sont neutres — **le chemin historique est bit à bit identique quand les nouvelles options ne sont pas utilisées** (les 5 tests d'origine passent sans modification).
- Interface : format (Entier/Carré/Rond), rotation et miroir, décalage de cadrage, retrait de fond avec tolérance, réglages de lumière et de couleur (contraste, luminosité, saturation, tramage) en repli, aperçu « Photo · réglages appliqués » dessiné depuis `prepareSource`.
- Tests : 9 nouveaux (`tests/import-photo.ts`), couvrant géométrie pixel près, cadrage, réglages, retrait de fond, format rond, tramage, normalisation.

## Feuille de route restante (ordre de valeur)

1. Rendu tambour/textile du prototype → `paint.ts` / `hoop.ts`.
2. Lecteur de simulation dans `EmbroideryView`.
3. Export PDF natif (le writer maison du prototype est un bon point de départ).
4. Liens de partage avec grille pour les patrons photo.
5. Édition de grille — à réserver aux patrons importés (elle romprait le lien recette ↔ rendu des rosaces).
6. Motifs figuratifs comme nouvelles entrées, avec la même discipline d'empreintes.

## Règles de portage

- Aucune modification du moteur protégé ni des exports historiques.
- Aucune dépendance CDN ; pas de polices externes.
- Le CSV reste protégé contre l'injection de formules ; les nouvelles surfaces respectent les exigences axe (`npm run test:a11y`).
- Chaque module porte ses tests Node et passe `npm run test:all` avant fusion.
