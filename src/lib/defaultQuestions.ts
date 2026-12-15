import type { Question } from "@/types/game";

/** Built-in demo deck: 10 general-knowledge multiple-choice questions. */
export const DEFAULT_QUESTIONS: Question[] = [
  {
    id: 1,
    question: "Which planet is known as the Red Planet?",
    options: ["Venus", "Mars", "Jupiter", "Mercury"],
    correctIndex: 1,
    explanation: "Mars looks red because of iron oxide (rust) on its surface.",
  },
  {
    id: 2,
    question: "What is the chemical formula of water?",
    options: ["CO2", "O2", "H2O", "NaCl"],
    correctIndex: 2,
    explanation: "A water molecule has two hydrogen atoms and one oxygen atom: H2O.",
  },
  {
    id: 3,
    question: "How many continents are there on Earth?",
    options: ["5", "6", "8", "7"],
    correctIndex: 3,
    explanation:
      "The common convention counts seven: Africa, Antarctica, Asia, Australia/Oceania, Europe, North America and South America.",
  },
  {
    id: 4,
    question: "Who painted the Mona Lisa?",
    options: ["Leonardo da Vinci", "Pablo Picasso", "Vincent van Gogh", "Michelangelo"],
    correctIndex: 0,
    explanation: "Leonardo da Vinci painted the Mona Lisa in the early 16th century.",
  },
  {
    id: 5,
    question: "Which is the largest ocean on Earth?",
    options: ["Atlantic Ocean", "Pacific Ocean", "Indian Ocean", "Arctic Ocean"],
    correctIndex: 1,
    explanation: "The Pacific Ocean covers about one third of Earth's surface.",
  },
  {
    id: 6,
    question: "Which gas do plants absorb from the air for photosynthesis?",
    options: ["Oxygen", "Nitrogen", "Carbon dioxide", "Hydrogen"],
    correctIndex: 2,
    explanation:
      "Plants take in carbon dioxide and use sunlight to turn it, with water, into sugar and oxygen.",
  },
  {
    id: 7,
    question: "How many sides does a hexagon have?",
    options: ["6", "5", "7", "8"],
    correctIndex: 0,
    explanation: "'Hexa' means six, so a hexagon has six sides.",
  },
  {
    id: 8,
    question: "Who wrote the play \"Romeo and Juliet\"?",
    options: ["Charles Dickens", "Jane Austen", "Mark Twain", "William Shakespeare"],
    correctIndex: 3,
    explanation: "William Shakespeare wrote Romeo and Juliet in the 1590s.",
  },
  {
    id: 9,
    question: "What is the hardest naturally occurring substance?",
    options: ["Gold", "Diamond", "Iron", "Quartz"],
    correctIndex: 1,
    explanation: "Diamond is the hardest known natural material (10 on the Mohs scale).",
  },
  {
    id: 10,
    question: "In which year did humans first land on the Moon?",
    options: ["1959", "1965", "1969", "1972"],
    correctIndex: 2,
    explanation: "Apollo 11 landed on the Moon on July 20, 1969.",
  },
];
