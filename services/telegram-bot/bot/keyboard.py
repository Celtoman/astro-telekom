from aiogram.types import InlineKeyboardMarkup, InlineKeyboardButton, ReplyKeyboardMarkup, KeyboardButton

MENU="🏠 Меню"
QUEUE="📥 Очередь"


def bottom():
    return ReplyKeyboardMarkup(keyboard=[[KeyboardButton(text=MENU),KeyboardButton(text=QUEUE)]],
                               resize_keyboard=True,is_persistent=True)


def buttons(rows):
    return InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text=title,callback_data=key) for title,key in row] for row in rows if row
    ])


HOME=[("В меню","home")]
