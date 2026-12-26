Fixed: Allowed hosts takes only real host names

In **Project settings > Environment**, a text such as `not a host!!` is no longer added as three hosts.
The page says what is wrong, and what you typed stays so that you can correct it. The host of a secret
is checked too.
