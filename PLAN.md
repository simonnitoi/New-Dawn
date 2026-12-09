In this directory, we are building a game called New Dawn. It is a hoi4-esque geopolitical strategy game, focused on economy, warfare, and internal management.

I have split it into 4 Chunks:
- Map design
   - ~~Step 1: Mercator-style map, hexagonal tiles, approximately 200 tall, 400 wide. Each tile has terrain type and population.~~
   - ~~Step 2: Dividing the map tiles into countries (changeable borders, only on land) and districts (fixed).~~
- Game mechanics
   - **Step 1: Internal economic, industrial, and population management. Each individual district has stats, contributing to the whole. (WE ARE HERE)**
   - Step 2: External politics and country-to-country interactions.
   - Step 3: Army production and division designs.
   - Step 4: Army battleplan algorithm.
   - Step 5: Detailed peace treaties.
   - Step 6: Population revolts and resistance.
   - Step 7: Tech tree.
   - Step 8: Game Saving mechanic.
- AI opponents
   - Step 1: Identifying and retrieving relevant information.
   - Step 2: Consolidating it all into abstracted stats to power the brain and it's reasoning.
   - Step 3: Designing the algorithm that decides NPC action from the stats.
   - Step 4: Providing each individual leader with personality traits to influence the style.
- Final UI and Polish:
   - Step 1: Create a menu screen, and settings screen.
   - Step 2: Make everything look polished and in a gritty theme.