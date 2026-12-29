Fixed: A stopped thread stays stopped

Stop now also ends the commands that an agent left running after its turn, and the thread does not start again by itself. A message that you send while the thread stops is not lost.
