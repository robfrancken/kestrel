-- Splitting and statementAt (mariadb, the MySQL cases plus MariaDB executable comments): comments, backslash escapes, DELIMITER, executable comments.
-- @case: double dash without a space is not a comment
SELECT 1--1; SELECT 2
-- @case: double dash and a space is a comment
SELECT 1 -- x; y
; SELECT 2
-- @case: double dash and a tab is a comment
SELECT 1 --	x; y
; SELECT 2
-- @case: double dash at the end of a line is a comment
SELECT 1 --
; SELECT 2
-- @case: hash comment on a line of its own
# about; one
SELECT 1; # trailing; comment
SELECT 2
-- @case: block comments do not nest
SELECT /* a /* b */ 1; SELECT 2
-- @case: backslash-escaped double quote
SELECT "a\";b"; SELECT 2
-- @case: escaped backslash before the closing quote
SELECT 'a\\'; SELECT 2
-- @case: doubled backtick
SELECT `a``;b` FROM t; SELECT 2
-- @case: dollar quotes are not special
SELECT $$;$$
-- @case: DELIMITER //
DELIMITER //
CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END//
DELIMITER ;
SELECT 3;
-- @case: DELIMITER $$ right after END
DELIMITER $$
CREATE FUNCTION f() RETURNS int BEGIN RETURN 1; END$$
DELIMITER ;
-- @case: lower-case delimiter ;;
delimiter ;;
SELECT 1;;
SELECT 2;;
delimiter ;
SELECT 3
-- @case: the delimiter inside a string or comment does not end a statement
DELIMITER //
SELECT '//' AS a, "x//" AS b /* // */ -- //
//
DELIMITER ;
-- @case: semicolons are plain text under another delimiter
DELIMITER //
CREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW BEGIN SET NEW.x = 1; SET NEW.y = 2; END //
DELIMITER ;
-- @case: last statement before the end without a delimiter
DELIMITER //
SELECT 1
-- @case: DELIMITER with leading whitespace and a trailing comment line
  DELIMITER $$
-- a comment
SELECT 1 $$
DELIMITER ;
SELECT 2
-- @case: executable comment statements
/*!40101 SET NAMES utf8mb4 */;
/*!50003 CREATE*/ /*!50017 DEFINER=`root`@`%`*/ /*!50003 TRIGGER t BEFORE INSERT ON a FOR EACH ROW SET NEW.x = 1 */;
SELECT 1
-- @case: plain comment statements are dropped
/* just a comment */;
-- @case: CREATE PROCEDURE without DELIMITER splits at each semicolon
CREATE PROCEDURE p() BEGIN SELECT 1; END
-- @case: statementAt on a DELIMITER line
DELIMITER //
SELECT 1//
DELIMITER ;
-- @case: MariaDB executable comments
/*M!100100 SET @x = 1 */;
/*!999999\- enable the sandbox mode */
SELECT 2
