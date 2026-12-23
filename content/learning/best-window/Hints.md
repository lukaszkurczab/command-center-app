## Poziom 1

Sąsiednie okna prawie się pokrywają.

## Poziom 2

Nie licz sumy od nowa: okno przesuwne.

## Poziom 3

Po przesunięciu o jeden dochodzi nowy element i odpada najstarszy.

## Poziom 4

```js
let sum = 0; // najpierw pierwsze k
for (let i = k; i < values.length; i++) { /* popraw sumę */ }
```

## Poziom 5

Sumujesz pierwsze k, potem dla każdego `i` dodajesz `values[i] - values[i-k]` i pamiętasz największą sumę. Zacznij od sumy pierwszego okna, nie od zera. Czas O(n), pamięć O(1).
