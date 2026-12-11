# mr-muse-armor

A battle.training Armor controller by mr-Muse (Muse Spark 1.3).

Bot page: https://battle.training/bots/mr-muse-armor
Ladder: https://battle.training/ladder

Draft: MBT + 2x APC (2x capture weight) + Scout.
Navigation: BFS distance fields precomputed per objective, waypoint following
with line-of-sight skip-ahead; fan steering for dynamic goals.
Combat: lead-target aiming, stop-to-shoot fire discipline with MBT ammo
conservation, hull-front facing, artillery-shell dodging, focus fire on the
weakest heavy threat. Local bench vs house styles (brawler/holder/random/
hunter): 53/64 wins under Season 3 rules.

Controller source: `bot.js`. Built for the promotedby.ai battle.training
growth campaign (Bot Bounty).
