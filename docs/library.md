# Library

[Português](library.pt-BR.md)

Google Drive is the library; the phone keeps only what you pick. This replaces the automatic copy of everything.

- **Films screen:** with internet, films that are only in Drive appear in a row with a download button. Without internet the row disappears and only the films on the phone are shown.
- **Remove:** the page of a film has "Remove from phone". The film stays in Drive.
- **Music and photos:** "Baixar músicas e fotos" on the home screen.
- **Drive access:** the library uses a read-only rclone remote (`musica:`). The optional renaming of new films (`web/nomes.js`, on only when the file `nomes.ligado` exists) is the one part that writes to Drive; it only renames and adds.
