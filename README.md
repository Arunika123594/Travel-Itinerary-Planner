# Travel Itinerary Planner

A full-stack travel itinerary planner built with React (frontend) and Node.js + Express + SQLite (backend).

## Features
- Create, edit, and delete trips
- Add day-by-day activities with optional time
- Persistent storage via SQLite (no external DB needed)

## Setup & Run

### Backend
```bash
cd backend
npm install
npm start
```
Runs on **http://localhost:5000**

### Frontend
```bash
cd frontend
npm install
npm start
```
Runs on **http://localhost:3000**

> Make sure the backend is running before starting the frontend.

## Project Structure
```
Travel Itinerary Planner/
├── backend/
│   ├── server.js          # Express API + SQLite logic
│   └── package.json
└── frontend/
    ├── public/
    │   └── index.html
    └── src/
        ├── App.js          # Router setup
        ├── api.js          # Axios API calls
        ├── index.js        # React entry point
        ├── index.css       # Global styles
        └── pages/
            ├── ItineraryList.js    # Home - list all trips
            ├── ItineraryForm.js    # Create / Edit trip
            └── ItineraryDetail.js  # View trip + manage activities
```
