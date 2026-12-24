Fixed: Agents repair failed checks while they wait for you

When a thread asked you for something, such as an account to connect, a problem that the Verifier found
stayed until you wrote. Now the agent fixes it by itself, and then asks again for what it needs. The
same goes for a failed build on its pull request.
