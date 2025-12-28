import express from "express";
import bodyParser from "body-parser";
import pg from "pg";
import axios from "axios";

const app = express();
const port = 3000;

const db = new pg.Client({
    user: "postgres",
    host: "localhost",
    database: "books",
    password: "admin",
    port: 5432,
});

db.connect();

app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static("public"));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const coversApi = "https://covers.openlibrary.org/b/";
var selectedBookId = -1;

function extractIsbnFromIA(iaArray) {
    if (!iaArray) return null;

    for (const entry of iaArray) {
        if (entry.startsWith("isbn_")) {
            return entry.replace("isbn_", ""); // remove prefix
        }
    }

    return null;
}
async function searchBook(query) {
    try {
        // Step 1: Search for the book
        const searchResponse = await fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(query)}`);
        const searchData = await searchResponse.json();

        if (!searchData.docs || searchData.docs.length === 0) {
            return { error: "No results found" };
        }

        // Take the first result (you can loop through if you want multiple)
        let i = 0;
        var books = []
        while (i < 5 && i < searchData.docs.length) {
            var book = searchData.docs[i];

            // Extract ISBN (if available)

            let isbn = book.isbn ? book.isbn[0] : null;

            if (!isbn && book.ia) {
                isbn = extractIsbnFromIA(book.ia);
            }

            // --- STEP 2: Try cover_edition_key ---
            if (!isbn && book.cover_edition_key) {
                const editionRes = await fetch(
                    `https://openlibrary.org/books/${book.cover_edition_key}.json`
                );
                const editionData = await editionRes.json();
                isbn = editionData.isbn_13?.[0] || editionData.isbn_10?.[0] || null;
            }

            // --- STEP 3: Try edition_key ---
            if (!isbn && book.edition_key && book.edition_key.length > 0) {
                const editionRes = await fetch(
                    `https://openlibrary.org/books/${book.edition_key[0]}.json`
                );
                const editionData = await editionRes.json();
                isbn = editionData.isbn_13?.[0] || editionData.isbn_10?.[0] || null;
            }

            // Cover URL (by ISBN or cover_i)
            let coverUrl = null;
            if (isbn) {
                coverUrl = `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg`;
            } else if (book.cover_i) {
                coverUrl = `https://covers.openlibrary.org/b/id/${book.cover_i}-M.jpg`;
            }

            // Step 2: Get description from the Work API
            let description = null;
            if (book.key) {
                const workResponse = await fetch(`https://openlibrary.org${book.key}.json`);
                const workData = await workResponse.json();
                description = workData.description
                    ? (typeof workData.description === "string" ? workData.description : workData.description.value)
                    : "No description available";
            }

            books.push({
                title: book.title,
                author: book.author_name ? book.author_name.join(", ") : "Unknown",
                isbn,
                coverUrl,
                description
            });
            i++;
        }
        return books;
    } catch (error) {
        console.error("Error fetching book:", error);
        return { error: "Something went wrong" };
    }
}

app.get("/", (req, res) => {
    res.render("index.ejs");
});

app.get("/book/:id", async (req, res) => {
    selectedBookId = req.params.id;
    var result = await db.query("SELECT book.id AS book_id, book.name, book.cover_url, book.description, notes.id AS note_id, notes.note FROM book LEFT OUTER JOIN notes ON book.id = notes.book_id WHERE book.id = $1", [selectedBookId]);
    var book = {};
    if (result.rows != 0) {
        var bookInfo = result.rows;
        var notes = [];
        bookInfo.forEach(book => {
            if (!book.note_id)
                return;
            var note = {
                id: book.note_id,
                note: book.note.trim()
            }
            notes.push(note)
        });

        book = {
            id: selectedBookId,
            coverUrl: bookInfo[0].cover_url,
            title: bookInfo[0].name,
            notes: notes
        };
    }
    res.render("bookinfo.ejs", { book: book });
});

app.get("/books", async (req, res) => {
    const result = await db.query("SELECT * from book");
    let books = result.rows;
    for (var i = 0; i < books.length; i++) {
        var coverUrl = books[i].cover_url
        books[i] = {
            id: books[i].id,
            isbn: books[i].isbn,
            title: books[i].name,
            description: books[i].description,
            link: books[i].link,
            coverUrl: coverUrl
        }
    }
    res.render("books.ejs", {
        books: books
    });
});

app.get("/search", async (req, res) => {
    var input = req.query.searchInput;

    // Example usage:
    let results = await searchBook(input);
    res.render("booksearch.ejs", { books: results, exists: false });
});

app.post('/notes/:id/edit', async (req, res) => {
    const { id } = req.params;
    const { text } = req.body;
    // update DB with new text
    await db.query('UPDATE notes SET note = $1 WHERE id = $2', [text, id]);
    res.redirect("/book/:" + id)
});

app.put('/notes/new', async (req, res) => {
    const { text } = req.body;
    // update DB with new text
    await db.query('insert into notes (book_id, note) values ($1, $2)', [selectedBookId, text]);
    // Send JSON back with book id and new note id
    res.json({ success: true, bookId: selectedBookId });

});

app.delete('/notes/:id', async (req, res) => {
    const { id } = req.params;
    // update DB with new text
    await db.query('DELETE from notes WHERE id = $1', [id]);
    res.json({ success: true, bookId: selectedBookId });
});

app.put('/book/add', async (req, res) => {
    const isbn = req.body.isbn;
    const name = req.body.title;
    const description = req.body.description;
    const cover_url = req.body.cover_url;
    const exists = await db.query(
        'SELECT isbn FROM book WHERE isbn = $1',
        [isbn]
    );

    if (exists.rows.length > 0) {
        return res.json({ success: false, exists: true });
    }

    const result = await db.query('insert into book (name, isbn, description, cover_url) values ($1, $2, $3, $4) RETURNING id', [name, isbn, description, cover_url]);
    selectedBookId = result.rows[0].id;
    if (result.rowCount > 0) {
        res.json({ success: true, exists: false });
    }
});

app.delete('/book/:id', async (req, res) => {
    const { id } = req.params;
    // update DB with new text
    await db.query('DELETE from book WHERE id = $1', [id]);
    res.json({ success: true, bookId: selectedBookId });
});

app.listen(port, () => {
    console.log(`server running on port ${port}`);
})