## Poziom 1

Liczy się nie tylko liczba nawiasów, ale też kolejność domykania.

## Poziom 2

Ostatnio otwarty domyka się pierwszy. Która struktura tak działa?

## Poziom 3

Otwierający odkładasz, zamykający musi pasować do tego z wierzchu. Na końcu nic nie może zostać.

## Poziom 4

```js
const pairs = { ")": "(", "]": "[", "}": "{" };
const stack = [];
```

## Poziom 5

Stos: otwierające wkładasz, przy zamykającym zdejmujesz i porównujesz z parą; po przejściu stos musi być pusty. Czas O(n), pamięć O(n).
