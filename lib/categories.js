export const PRODUCT_CATEGORIES = [
    "Electronics",
    "Clothing",
    "Home & Kitchen",
    "Beauty & Health",
    "Toys & Games",
    "Sports & Outdoors",
    "Books & Media",
    "Food & Drink",
    "Hobbies & Crafts",
    "Others",
];

export function isValidCategory(category) {
    return typeof category === "string" && PRODUCT_CATEGORIES.includes(category.trim());
}
